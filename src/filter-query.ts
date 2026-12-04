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
  /** Relevance score: higher sorts first (exact 1000 > title 550-900 > meta 400+ > file 300+ > body 200+ > fuzzy 120+ > ai 50-99). */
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

function compactText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

/** Splits on unquoted `OR` (case-sensitive uppercase `OR`, like GitHub search, so lowercase "or" stays a normal word). */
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

function termInText(term: TextTerm, text: string, compact: string): boolean {
  if (text.includes(term.raw)) return true;
  if (!term.quoted && term.compact.length >= 3 && compact.includes(term.compact)) return true;
  return false;
}

function isWordBoundaryMatch(text: string, needle: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`, 'i').test(text);
}

/** True when `needle` (length >= 4) is within Damerau-Levenshtein edit distance 1 of `word` (catches 1-char typos/transpositions). */
function withinOneEdit(needle: string, word: string): boolean {
  const a = needle;
  const b = word;
  const diff = Math.abs(a.length - b.length);
  if (diff > 1 || a.length < 4 || b.length < 4) return false;
  if (a === b) return true;
  if (a.length === b.length) {
    let mismatches = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] === b[i]) continue;
      // Adjacent transposition (e.g. "virtulization" / "notificaiton") counts as 1 edit.
      if (mismatches === 0 && i + 1 < a.length && a[i] === b[i + 1] && a[i + 1] === b[i]) {
        mismatches += 1;
        i += 1;
        continue;
      }
      mismatches += 1;
      if (mismatches > 1) return false;
    }
    return mismatches === 1;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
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
  if (term.quoted || term.raw.length < 4 || /^#?\d+$/.test(term.raw)) return false;
  return words.some((word) => word.startsWith(term.raw) || withinOneEdit(term.raw, word));
}

interface PullSearchFields {
  title: string;
  compactTitle: string;
  meta: string;
  compactMeta: string;
  metaWords: string[];
  filesJoined: string;
  compactFiles: string;
  body: string;
  compactBody: string;
  full: string;
  compactFull: string;
}

function pullFields(pull: PullRequest): PullSearchFields {
  const title = pull.title.toLowerCase();
  const meta = `${title} ${pull.repository.nameWithOwner.toLowerCase()} #${pull.number} ${(pull.author?.login ?? '').toLowerCase()} ${pull.headRefName.toLowerCase()} ${pull.baseRefName.toLowerCase()}`;
  const filesJoined = (pull.filePaths ?? []).join(' ').toLowerCase();
  const body = (pull.bodyExcerpt ?? '').toLowerCase();
  const full = `${meta}${filesJoined === '' ? '' : ` ${filesJoined}`}${body === '' ? '' : ` ${body}`}`;
  const metaWords = meta.split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
  return {
    title,
    compactTitle: compactText(title),
    meta,
    compactMeta: compactText(meta),
    metaWords,
    filesJoined,
    compactFiles: compactText(filesJoined),
    body,
    compactBody: compactText(body),
    full,
    compactFull: compactText(full),
  };
}

function clauseHardPass(pull: PullRequest, clause: FilterClause, fields: PullSearchFields, isStacked: boolean, now: number): boolean {
  if (clause.qualifiers.some((qualifier) => !matchesQualifier(pull, qualifier, isStacked, now))) return false;
  if (clause.negativeText.length === 0) return true;
  return clause.negativeText.every((term) => !termInText(term, fields.full, fields.compactFull));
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

  // 2. Exact phrase in title
  const phrase = terms.map((term) => term.raw).join(' ');
  const phrasePos = fields.title.indexOf(phrase);
  if (phrasePos >= 0) {
    const boundary = isWordBoundaryMatch(fields.title, phrase) ? 60 : 0;
    const prefix = phrasePos === 0 ? 30 : Math.max(0, 20 - Math.floor(phrasePos / 4));
    const exactFull = fields.title === phrase ? 50 : 0;
    return { score: 800 + exactFull + boundary + prefix, kind: 'exact' };
  }

  // 3 & 4. Every positive token in title (word-boundary hits rank above mid-word substring hits)
  if (terms.every((term) => termInText(term, fields.title, fields.compactTitle))) {
    const boundaryCount = terms.filter((term) => isWordBoundaryMatch(fields.title, term.raw)).length;
    const allBoundaries = boundaryCount === terms.length;
    const base = allBoundaries ? 650 : 550;
    const posBonus = terms.reduce((sum, term) => {
      const idx = fields.title.indexOf(term.raw);
      return sum + (idx >= 0 ? Math.max(0, 15 - Math.floor(idx / 6)) : 0);
    }, 0);
    return { score: base + boundaryCount * 10 + Math.min(40, posBonus), kind: 'title' };
  }

  // 5. All positive tokens across title + repo + branch + author + #number
  if (terms.every((term) => termInText(term, fields.meta, fields.compactMeta))) {
    const inTitle = terms.filter((term) => termInText(term, fields.title, fields.compactTitle)).length;
    return { score: 400 + inTitle * 30, kind: 'meta' };
  }

  // 6. All positive tokens once touched file paths are included
  if (fields.filesJoined !== '') {
    const metaAndFiles = `${fields.meta} ${fields.filesJoined}`;
    const compactMetaAndFiles = `${fields.compactMeta}${fields.compactFiles}`;
    if (terms.every((term) => termInText(term, metaAndFiles, compactMetaAndFiles))) {
      const matchedFile = (pull.filePaths ?? []).find((path) => {
        const lower = path.toLowerCase();
        const compact = compactText(lower);
        return terms.some((term) => termInText(term, lower, compact));
      });
      return { score: 300, kind: 'file', matchedFile };
    }
  }

  // 7. All positive tokens once PR body excerpt is included
  if (fields.body !== '' && terms.every((term) => termInText(term, fields.full, fields.compactFull))) {
    const inTitle = terms.filter((term) => termInText(term, fields.title, fields.compactTitle)).length;
    return { score: 200 + inTitle * 20, kind: 'body' };
  }

  // 8. Typo-tolerant 1-edit / prefix fuzzy fallback on title, repo, branch, author
  if (terms.every((term) => termInText(term, fields.meta, fields.compactMeta) || fuzzyMatchesWords(term, fields.metaWords))) {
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
  const threshold = options.semanticThreshold ?? 0.6;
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
  const pattern = new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'gi');
  return title
    .split(pattern)
    .map((part, index) => (index % 2 === 1 ? `<mark class="filter-hit">${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}
