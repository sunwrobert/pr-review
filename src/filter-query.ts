import type { PullRequest } from './github';
import { diffSize, hoursSinceUpdate, isGreen, isReady, isSmall } from './smart';
import { isBlockedByRules, isChecksPending, isConflicted, isFailing, needsAttention } from './status';

export type QualifierKey = 'repo' | 'author' | 'branch' | 'base' | 'file' | 'is' | 'has' | 'lines' | 'files' | 'age';

export interface Qualifier {
  key: QualifierKey;
  value: string;
  negated: boolean;
}

export interface TextTerm {
  raw: string;
  compact: string;
  quoted: boolean;
  negated: boolean;
}

export interface FilterClause {
  positiveText: TextTerm[];
  negativeText: TextTerm[];
  qualifiers: Qualifier[];
}

export interface FilterQuery {
  raw: string;
  /** Disjunction of AND-clauses split on uppercase `OR`. A single clause is the normal AND query. */
  clauses: FilterClause[];
  /** Union of all positive text terms across clauses (used for highlighting). */
  positiveText: TextTerm[];
  /** Positive free-text query joined for semantic search (excludes qualifiers and negated terms). */
  semanticText: string;
  isEmpty: boolean;
}

export type MatchKind = 'none' | 'exact' | 'title' | 'meta' | 'file' | 'body' | 'fuzzy' | 'ai';

export interface MatchEvaluation {
  /** Relevance score: higher sorts first (exact # / repo / scope > title word-boundary > meta word-start > file > body > fuzzy > ai). */
  score: number;
  kind: MatchKind;
  /** First matching touched file path when `kind === 'file'`. */
  matchedFile?: string;
}

const QUALIFIER_ALIASES: Record<string, QualifierKey> = {
  repo: 'repo',
  author: 'author',
  from: 'author',
  branch: 'branch',
  head: 'branch',
  base: 'base',
  file: 'file',
  path: 'file',
  is: 'is',
  has: 'has',
  lines: 'lines',
  size: 'lines',
  files: 'files',
  age: 'age',
  updated: 'age',
};

/** Short unquoted tokens (<= 4 chars, e.g. `ori`, `mcp`, `api`, `ui`, `db`) only match at word starts, never mid-word (`historical`, `priority`, `stories`). */
const SHORT_WORD_START_LIMIT = 4;

/** Compound suffixes & extensions stripped from file paths for plain-word search (still searchable via `file:` or punctuated terms like `.test.tsx`). */
const FILE_SUFFIX_NOISE = /(?:\.(?:test|spec|tests|specs|stories|story|snap|snapshot|fixture|fixtures|mock|mocks|e2e|unit|integration|bench|d|config|types))*\.[a-z0-9]{1,8}$/i;

/** Ubiquitous path/code/template words that flood file & body matches (e.g. searching `test` shouldn't match every PR with `*.test.tsx` or `## Test plan`). */
const BOILERPLATE_WORDS = new Set([
  'test', 'tests', 'testing', 'tested', 'spec', 'specs',
  'mock', 'mocks', 'fixture', 'fixtures', 'story', 'stories', 'snap', 'snapshot', 'snapshots',
  'src', 'lib', 'app', 'apps', 'pkg', 'package', 'packages', 'project', 'projects', 'service', 'services',
  'dist', 'build', 'public', 'internal', 'common', 'shared', 'core',
  'index', 'mod', 'main', 'util', 'utils', 'helper', 'helpers', 'type', 'types', 'config', 'file', 'files', 'code',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'py', 'go', 'md', 'mdx', 'json', 'css', 'scss', 'html', 'yml', 'yaml', 'toml', 'sql', 'sh',
  'fix', 'fixes', 'fixed', 'add', 'adds', 'added', 'update', 'updates', 'updated', 'remove', 'removed', 'change', 'changes',
  'check', 'checks', 'lint', 'plan', 'summary', 'verify', 'verified', 'verification', 'review', 'pr', 'pull', 'request', 'branch', 'commit', 'merge', 'merged',
]);

function isBoilerplateTerm(term: TextTerm): boolean {
  return !term.quoted && !/[^a-z0-9]/.test(term.raw) && BOILERPLATE_WORDS.has(term.raw);
}

/** Strips extensions, `.test.tsx`/`.spec.ts` suffixes, and boilerplate directory segments so plain-word search only hits meaningful module names. */
function meaningfulFileWords(paths: readonly string[]): string[] {
  const words: string[] = [];
  for (const path of paths) {
    const cleaned = path.replace(FILE_SUFFIX_NOISE, '');
    for (const word of extractWords(cleaned)) {
      if (!BOILERPLATE_WORDS.has(word)) words.push(word);
    }
  }
  return words;
}

function compactText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Splits text on camelCase boundaries and punctuation/whitespace into lowercase words. */
export function extractWords(text: string): string[] {
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

/** Extracts the conventional commit scope from a PR title, e.g. `fix(ori): ...` -> `ori`. */
export function conventionalScope(title: string): string | null {
  const match = /^\w+\(([^)]+)\):/.exec(title.trim());
  return match?.[1]?.trim().toLowerCase() ?? null;
}

function parseClause(segment: string): FilterClause {
  const positiveText: TextTerm[] = [];
  const negativeText: TextTerm[] = [];
  const qualifiers: Qualifier[] = [];
  let index = 0;

  while (index < segment.length) {
    while (index < segment.length && /\s/.test(segment[index]!)) index += 1;
    if (index >= segment.length) break;

    let negated = false;
    if (segment[index] === '-' && index + 1 < segment.length && !/\s/.test(segment[index + 1]!)) {
      negated = true;
      index += 1;
    }

    let token = '';
    let quoted = false;
    if (segment[index] === '"') {
      quoted = true;
      index += 1;
      const start = index;
      while (index < segment.length && segment[index] !== '"') index += 1;
      token = segment.slice(start, index);
      if (index < segment.length && segment[index] === '"') index += 1;
    } else {
      const start = index;
      while (index < segment.length && !/\s/.test(segment[index]!)) index += 1;
      token = segment.slice(start, index);
    }

    const lower = token.toLowerCase();
    if (lower === '') continue;

    if (!quoted) {
      const colon = lower.indexOf(':');
      if (colon > 0 && colon < lower.length - 1) {
        const key = QUALIFIER_ALIASES[lower.slice(0, colon)];
        const value = lower.slice(colon + 1);
        if (key != null && value !== '') {
          qualifiers.push({ key, value, negated });
          continue;
        }
      }
    }

    const term: TextTerm = { raw: lower, compact: compactText(lower), quoted, negated };
    if (negated) negativeText.push(term);
    else positiveText.push(term);
  }

  return { positiveText, negativeText, qualifiers };
}

/** Splits on unquoted uppercase `OR`, keeping lowercase "or" as a normal word. */
function splitOrClauses(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let index = 0;
  while (index < input.length) {
    const ch = input[index]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      index += 1;
      continue;
    }
    if (!inQuotes && input.slice(index, index + 4).match(/^\sOR\s/) && current.trim() !== '') {
      parts.push(current.trim());
      current = '';
      index += 4;
      continue;
    }
    current += ch;
    index += 1;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

/**
 * Parses a `/filter` string into OR-separated AND-clauses with positive/negative text tokens and structured qualifiers.
 * Unknown `key:value` prefixes (e.g. `fix(web):`) remain plain text tokens.
 */
export function parseFilterQuery(raw: string): FilterQuery {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { raw: trimmed, clauses: [], positiveText: [], semanticText: '', isEmpty: true };
  }
  const clauses = splitOrClauses(trimmed)
    .map(parseClause)
    .filter((clause) => clause.positiveText.length > 0 || clause.negativeText.length > 0 || clause.qualifiers.length > 0);
  const positiveText = clauses.flatMap((clause) => clause.positiveText);
  const semanticText = positiveText
    .map((term) => term.raw)
    .filter((text) => !/^#?\d+$/.test(text))
    .join(' ')
    .trim();

  return {
    raw: trimmed,
    clauses,
    positiveText,
    semanticText,
    isEmpty: clauses.length === 0,
  };
}

function compareNumber(actual: number, expr: string): boolean {
  const match = /^(<=|>=|<|>|=)?(\d+(?:\.\d+)?)$/.exec(expr);
  if (match == null) return false;
  const op = match[1] ?? '=';
  const target = Number(match[2]);
  if (op === '<') return actual < target;
  if (op === '<=') return actual <= target;
  if (op === '>') return actual > target;
  if (op === '>=') return actual >= target;
  return actual === target;
}

function compareAgeHours(actualHours: number, expr: string): boolean {
  const match = /^(<=|>=|<|>|=)?(\d+(?:\.\d+)?)(m|h|d|w)?$/.exec(expr);
  if (match == null) return false;
  const op = match[1] ?? '<=';
  const amount = Number(match[2]);
  const unit = match[3] ?? 'd';
  const multiplier = unit === 'm' ? 1 / 60 : unit === 'h' ? 1 : unit === 'w' ? 168 : 24;
  const targetHours = amount * multiplier;
  if (op === '<') return actualHours < targetHours;
  if (op === '<=') return actualHours <= targetHours;
  if (op === '>') return actualHours > targetHours;
  if (op === '>=') return actualHours >= targetHours;
  return Math.abs(actualHours - targetHours) < 1;
}

function matchesIsFlag(pull: PullRequest, flag: string, isStacked: boolean): boolean {
  switch (flag) {
    case 'ready':
      return isReady(pull);
    case 'unready':
    case 'attention':
      return needsAttention(pull);
    case 'draft':
      return pull.isDraft;
    case 'open':
    case 'non-draft':
      return !pull.isDraft;
    case 'conflict':
    case 'conflicted':
    case 'conflicts':
      return isConflicted(pull);
    case 'failing':
    case 'fail':
    case 'failed':
      return isFailing(pull);
    case 'pending':
    case 'running':
      return isChecksPending(pull);
    case 'green':
    case 'passing':
      return isGreen(pull);
    case 'approved':
      return pull.reviewDecision === 'APPROVED';
    case 'unapproved':
      return pull.reviewDecision !== 'APPROVED';
    case 'changes':
    case 'changes-requested':
      return pull.reviewDecision === 'CHANGES_REQUESTED';
    case 'blocked':
      return isBlockedByRules(pull);
    case 'queued':
      return pull.queueEntry != null;
    case 'stacked':
    case 'stack':
      return pull.stack != null || isStacked;
    case 'small':
      return isSmall(pull);
    default:
      return false;
  }
}

function matchesHasFlag(pull: PullRequest, flag: string, isStacked: boolean): boolean {
  switch (flag) {
    case 'threads':
    case 'thread':
    case 'comments':
      return (pull.openThreads ?? 0) > 0;
    case 'conflicts':
    case 'conflict':
      return isConflicted(pull);
    case 'queue':
      return pull.queueEntry != null;
    case 'stack':
      return pull.stack != null || isStacked;
    default:
      return false;
  }
}

function matchesQualifier(pull: PullRequest, qualifier: Qualifier, isStacked: boolean, now: number): boolean {
  let matched = false;
  switch (qualifier.key) {
    case 'repo':
      matched = pull.repository.nameWithOwner.toLowerCase().includes(qualifier.value);
      break;
    case 'author':
      matched = (pull.author?.login ?? '').toLowerCase().includes(qualifier.value);
      break;
    case 'branch':
      matched = pull.headRefName.toLowerCase().includes(qualifier.value);
      break;
    case 'base':
      matched = pull.baseRefName.toLowerCase().includes(qualifier.value);
      break;
    case 'file':
      matched = (pull.filePaths ?? []).some((path) => path.toLowerCase().includes(qualifier.value));
      break;
    case 'is':
      matched = matchesIsFlag(pull, qualifier.value, isStacked);
      break;
    case 'has':
      matched = matchesHasFlag(pull, qualifier.value, isStacked);
      break;
    case 'lines':
      matched = compareNumber(diffSize(pull), qualifier.value);
      break;
    case 'files':
      matched = compareNumber(pull.changedFiles, qualifier.value);
      break;
    case 'age':
      matched = compareAgeHours(hoursSinceUpdate(pull, now), qualifier.value);
      break;
    default:
      matched = qualifier.key satisfies never;
  }
  return qualifier.negated ? !matched : matched;
}

function isWordBoundaryMatch(text: string, needle: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`, 'i').test(text);
}

/** Word-start match: avoids matching short words (`ori`, `api`, `ui`) inside unrelated words (`historical`, `priority`, `stories`, `build`). */
function termStartsWord(term: TextTerm, words: readonly string[], rawText: string, exactOnlyShort = false): boolean {
  if (term.quoted) return rawText.includes(term.raw);
  // Tokens with punctuation (e.g. `fix(web):`, `file-40015.ts`, `#6315`) match directly verbatim.
  if (/[^a-z0-9]/.test(term.raw)) return rawText.includes(term.raw);
  if (exactOnlyShort && term.raw.length <= 3) return words.includes(term.raw);
  return words.some((word) => word.startsWith(term.raw));
}

/** Substring / punctuation-normalized match — disabled for short tokens (<= 4 chars) so `ori` never hits `priority` or `stories`. */
function termMatchesText(term: TextTerm, words: readonly string[], rawText: string, compact: string, allowMidWord = true, exactOnlyShort = false): boolean {
  if (termStartsWord(term, words, rawText, exactOnlyShort)) return true;
  if (!allowMidWord || term.quoted) return false;
  if (term.raw.length <= SHORT_WORD_START_LIMIT) return false;
  if (rawText.includes(term.raw)) return true;
  return term.compact.length >= 5 && compact.includes(term.compact);
}

/** True when `needle` (length >= 5) is within Damerau-Levenshtein edit distance 1 of `word` (catches 1-char typos/transpositions). */
function withinOneEdit(needle: string, word: string): boolean {
  const diff = Math.abs(needle.length - word.length);
  if (diff > 1 || needle.length < 5 || word.length < 5) return false;
  if (needle === word) return true;
  if (needle.length === word.length) {
    let mismatches = 0;
    for (let i = 0; i < needle.length; i += 1) {
      if (needle[i] === word[i]) continue;
      if (mismatches === 0 && i + 1 < needle.length && needle[i] === word[i + 1] && needle[i + 1] === word[i]) {
        mismatches += 1;
        i += 1;
        continue;
      }
      mismatches += 1;
      if (mismatches > 1) return false;
    }
    return mismatches === 1;
  }
  const [shorter, longer] = needle.length < word.length ? [needle, word] : [word, needle];
  let si = 0;
  let li = 0;
  let skipped = false;
  while (si < shorter.length && li < longer.length) {
    if (shorter[si] === longer[li]) {
      si += 1;
      li += 1;
    } else if (!skipped) {
      skipped = true;
      li += 1;
    } else {
      return false;
    }
  }
  return true;
}

function fuzzyMatchesWords(term: TextTerm, words: readonly string[]): boolean {
  if (term.quoted || term.raw.length < 5 || /^#?\d+$/.test(term.raw)) return false;
  return words.some((word) => withinOneEdit(term.raw, word));
}

interface PullSearchFields {
  title: string;
  compactTitle: string;
  titleWords: string[];
  repoShort: string;
  repoWords: string[];
  scope: string | null;
  meta: string;
  compactMeta: string;
  metaWords: string[];
  filesJoined: string;
  meaningfulFileText: string;
  compactMeaningfulFiles: string;
  meaningfulFileWords: string[];
  body: string;
  compactBody: string;
  bodyWords: string[];
  metaAndBody: string;
  compactMetaAndBody: string;
  metaAndBodyWords: string[];
}

function pullFields(pull: PullRequest): PullSearchFields {
  const title = pull.title.toLowerCase();
  const repoFull = pull.repository.nameWithOwner;
  const repoShort = (repoFull.split('/').at(-1) ?? repoFull).toLowerCase();
  const scope = conventionalScope(pull.title);
  const metaRaw = `${pull.title} ${repoFull} #${pull.number} ${pull.author?.login ?? ''} ${pull.headRefName} ${pull.baseRefName}`;
  const meta = metaRaw.toLowerCase();
  const filePaths = pull.filePaths ?? [];
  const filesJoined = filePaths.join(' ').toLowerCase();
  const cleanFileWords = meaningfulFileWords(filePaths);
  const meaningfulFileText = cleanFileWords.join(' ');
  const bodyRaw = pull.bodyExcerpt ?? '';
  const body = bodyRaw.toLowerCase();

  const titleWords = extractWords(pull.title);
  const repoWords = extractWords(repoFull);
  const metaWords = extractWords(metaRaw);
  const bodyWords = bodyRaw === '' ? [] : extractWords(bodyRaw);
  const metaAndBody = body === '' ? meta : `${meta} ${body}`;

  return {
    title,
    compactTitle: compactText(title),
    titleWords,
    repoShort,
    repoWords,
    scope,
    meta,
    compactMeta: compactText(meta),
    metaWords,
    filesJoined,
    meaningfulFileText,
    compactMeaningfulFiles: compactText(meaningfulFileText),
    meaningfulFileWords: cleanFileWords,
    body,
    compactBody: compactText(body),
    bodyWords,
    metaAndBody,
    compactMetaAndBody: compactText(metaAndBody),
    metaAndBodyWords: [...metaWords, ...bodyWords],
  };
}

function clauseHardPass(pull: PullRequest, clause: FilterClause, fields: PullSearchFields, isStacked: boolean, now: number): boolean {
  if (clause.qualifiers.some((qualifier) => !matchesQualifier(pull, qualifier, isStacked, now))) return false;
  if (clause.negativeText.length === 0) return true;
  return clause.negativeText.every((term) => {
    // Negating boilerplate like `-test` excludes test PRs by title/branch/repo without hiding feature PRs that include `.test.tsx` or `## Test plan`.
    if (isBoilerplateTerm(term)) return !termMatchesText(term, fields.metaWords, fields.meta, fields.compactMeta);
    if (termMatchesText(term, fields.metaAndBodyWords, fields.metaAndBody, fields.compactMetaAndBody)) return false;
    if (fields.filesJoined === '') return true;
    const isPathLiteral = /[^a-z0-9]/.test(term.raw);
    return isPathLiteral
      ? !fields.filesJoined.includes(term.raw)
      : !termMatchesText(term, fields.meaningfulFileWords, fields.meaningfulFileText, fields.compactMeaningfulFiles);
  });
}

function evaluateClause(pull: PullRequest, clause: FilterClause, fields: PullSearchFields, isStacked: boolean, now: number): MatchEvaluation {
  if (!clauseHardPass(pull, clause, fields, isStacked, now)) return { score: 0, kind: 'none' };
  const terms = clause.positiveText;
  if (terms.length === 0) return { score: 500, kind: 'meta' };

  // 1. Exact PR number hit (#6315 or 6315)
  if (terms.length === 1) {
    const numMatch = /^#?(\d+)$/.exec(terms[0]!.raw);
    if (numMatch != null && Number(numMatch[1]) === pull.number) return { score: 1_000, kind: 'exact' };
  }

  // 2. Exact repo short name (e.g. searching `ori` -> `OpenRouterIncubator/ori`) or exact conventional scope (`fix(ori):`)
  if (terms.length === 1 && !terms[0]!.quoted) {
    const token = terms[0]!.raw;
    const isExactRepo = fields.repoShort === token;
    const isExactScope = fields.scope === token;
    if (isExactRepo || isExactScope) {
      return { score: (isExactRepo ? 940 : 900) + (isExactRepo && isExactScope ? 20 : 0), kind: 'exact' };
    }
  }

  // 3. Exact word-boundary phrase in title (e.g. `retry Ori setup` or `Popover icon fix`)
  const phrase = terms.map((term) => term.raw).join(' ');
  if (isWordBoundaryMatch(fields.title, phrase)) {
    const phrasePos = fields.title.indexOf(phrase);
    const prefix = phrasePos === 0 ? 30 : Math.max(0, 20 - Math.floor(Math.max(0, phrasePos) / 4));
    const exactFull = fields.title === phrase ? 40 : 0;
    return { score: 840 + exactFull + prefix, kind: 'exact' };
  }

  // 4. Every positive token matches at a word start in the title
  if (terms.every((term) => termStartsWord(term, fields.titleWords, fields.title))) {
    const exactWords = terms.filter((term) => fields.titleWords.includes(term.raw)).length;
    const posBonus = terms.reduce((sum, term) => {
      const idx = fields.title.indexOf(term.raw);
      return sum + (idx >= 0 ? Math.max(0, 12 - Math.floor(idx / 6)) : 0);
    }, 0);
    return { score: 700 + exactWords * 15 + Math.min(35, posBonus), kind: 'title' };
  }

  // 5. Every positive token matches at a word start across title + repo + branch + base + author
  if (terms.every((term) => termStartsWord(term, fields.metaWords, fields.meta))) {
    const hitsRepoExact = terms.some((term) => fields.repoShort === term.raw) ? 80 : 0;
    const inTitle = terms.filter((term) => termStartsWord(term, fields.titleWords, fields.title)).length;
    return { score: 560 + hitsRepoExact + inTitle * 25, kind: 'meta' };
  }

  // 6. Mid-word / compact match in title or metadata (only for tokens >= 5 chars or quoted phrases)
  if (terms.every((term) => termMatchesText(term, fields.titleWords, fields.title, fields.compactTitle))) {
    return { score: 480, kind: 'title' };
  }
  if (terms.every((term) => termMatchesText(term, fields.metaWords, fields.meta, fields.compactMeta))) {
    return { score: 420, kind: 'meta' };
  }

  // 7. Touched file paths match (plain words ignore extensions, `.test.tsx`/`.spec.ts` suffixes, and boilerplate folders; punctuated path literals like `.test.tsx` match raw paths)
  if (fields.filesJoined !== '') {
    const fileTermMatches = (term: TextTerm): boolean => {
      if (termMatchesText(term, fields.metaWords, fields.meta, fields.compactMeta)) return true;
      if (isBoilerplateTerm(term)) return false;
      if (/[^a-z0-9]/.test(term.raw)) return fields.filesJoined.includes(term.raw);
      return termMatchesText(term, fields.meaningfulFileWords, fields.meaningfulFileText, fields.compactMeaningfulFiles);
    };
    if (terms.every(fileTermMatches)) {
      const matchedFile = (pull.filePaths ?? []).find((path) => {
        const lower = path.toLowerCase();
        const words = meaningfulFileWords([path]);
        const text = words.join(' ');
        const compact = compactText(text);
        return terms.some((term) => {
          if (isBoilerplateTerm(term)) return false;
          if (/[^a-z0-9]/.test(term.raw)) return lower.includes(term.raw);
          return termMatchesText(term, words, text, compact);
        });
      });
      return { score: 320, kind: 'file', matchedFile };
    }
  }

  // 8. PR body excerpt match (skip boilerplate words like `test`/`summary`/`plan` that appear in nearly every PR template; exact word match for <=3-char tokens)
  if (
    fields.body !== '' &&
    terms.every((term) =>
      isBoilerplateTerm(term)
        ? termMatchesText(term, fields.metaWords, fields.meta, fields.compactMeta)
        : termMatchesText(term, fields.metaAndBodyWords, fields.metaAndBody, fields.compactMetaAndBody, false, true),
    )
  ) {
    const inTitle = terms.filter((term) => termStartsWord(term, fields.titleWords, fields.title)).length;
    return { score: 220 + inTitle * 20, kind: 'body' };
  }

  // 9. Typo-tolerant 1-edit fuzzy fallback on title/repo/branch/author (tokens >= 5 chars only)
  if (terms.every((term) => termMatchesText(term, fields.metaWords, fields.meta, fields.compactMeta) || fuzzyMatchesWords(term, fields.metaWords))) {
    return { score: 120, kind: 'fuzzy' };
  }

  return { score: 0, kind: 'none' };
}

/** Hard constraints (at least one OR-clause has all qualifiers and `-excluded` terms satisfied). */
export function passesHardConstraints(pull: PullRequest, query: FilterQuery, isStacked = false, now = Date.now()): boolean {
  if (query.isEmpty) return true;
  const fields = pullFields(pull);
  return query.clauses.some((clause) => clauseHardPass(pull, clause, fields, isStacked, now));
}

/** Evaluates local match quality across all OR-clauses, returning the strongest match. */
export function evaluateLocalMatch(pull: PullRequest, query: FilterQuery, isStacked = false, now = Date.now()): MatchEvaluation {
  if (query.isEmpty) return { score: 500, kind: 'meta' };
  const fields = pullFields(pull);
  let best: MatchEvaluation = { score: 0, kind: 'none' };
  for (const clause of query.clauses) {
    const next = evaluateClause(pull, clause, fields, isStacked, now);
    if (next.score > best.score) best = next;
  }
  return best;
}

/** Combines local match score with optional Jev semantic score (0..1) into one unified ranking score. */
export function evaluateMatch(
  pull: PullRequest,
  query: FilterQuery,
  options: { isStacked?: boolean; now?: number; semanticScore?: number; semanticThreshold?: number } = {},
): MatchEvaluation {
  const isStacked = options.isStacked ?? false;
  const now = options.now ?? Date.now();
  const local = evaluateLocalMatch(pull, query, isStacked, now);
  if (local.score > 0) return local;
  const threshold = options.semanticThreshold ?? 0.7;
  const ai = options.semanticScore;
  if (ai != null && ai >= threshold && passesHardConstraints(pull, query, isStacked, now)) {
    return { score: 50 + ai * 49, kind: 'ai' };
  }
  return { score: 0, kind: 'none' };
}

/** Highlights positive text tokens inside an already-plain PR title string, returning escaped HTML. */
export function highlightTitleHtml(title: string, query: FilterQuery, escapeHtml: (text: string) => string): string {
  const needles = [...new Set(query.positiveText.map((term) => term.raw).filter((term) => term.length >= 2 && !/^#?\d+$/.test(term)))];
  if (needles.length === 0) return escapeHtml(title);
  needles.sort((left, right) => right.length - left.length);
  const parts = needles.map((term) => (term.length <= SHORT_WORD_START_LIMIT ? `\\b${escapeRegExp(term)}` : escapeRegExp(term)));
  const pattern = new RegExp(`(${parts.join('|')})`, 'gi');
  return title
    .split(pattern)
    .map((part, index) => (index % 2 === 1 ? `<mark class="filter-hit">${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}
