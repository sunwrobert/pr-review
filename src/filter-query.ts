import type { PullRequest } from './github';
import { isGreen, isReady, isSmall } from './smart';
import { isBlockedByRules, isChecksPending, isConflicted, isFailing, needsAttention } from './status';

export type QualifierKey = 'repo' | 'author' | 'branch' | 'base' | 'is' | 'has';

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

export interface FilterQuery {
  raw: string;
  positiveText: TextTerm[];
  negativeText: TextTerm[];
  qualifiers: Qualifier[];
  /** Positive free-text query joined for semantic search (excludes qualifiers and negated terms). */
  semanticText: string;
  isEmpty: boolean;
}

const QUALIFIER_ALIASES: Record<string, QualifierKey> = {
  repo: 'repo',
  author: 'author',
  from: 'author',
  branch: 'branch',
  head: 'branch',
  base: 'base',
  is: 'is',
  has: 'has',
};

function compactText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Parses a `/filter` string into positive/negative text tokens and structured qualifiers.
 * Unknown `key:value` prefixes (e.g. `fix(web):` from conventional commit titles) stay plain text tokens.
 */
export function parseFilterQuery(raw: string): FilterQuery {
  const positiveText: TextTerm[] = [];
  const negativeText: TextTerm[] = [];
  const qualifiers: Qualifier[] = [];
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { raw: trimmed, positiveText, negativeText, qualifiers, semanticText: '', isEmpty: true };
  }

  let index = 0;
  while (index < trimmed.length) {
    while (index < trimmed.length && /\s/.test(trimmed[index]!)) index += 1;
    if (index >= trimmed.length) break;

    let negated = false;
    if (trimmed[index] === '-' && index + 1 < trimmed.length && !/\s/.test(trimmed[index + 1]!)) {
      negated = true;
      index += 1;
    }

    let token = '';
    let quoted = false;
    if (trimmed[index] === '"') {
      quoted = true;
      index += 1;
      const start = index;
      while (index < trimmed.length && trimmed[index] !== '"') index += 1;
      token = trimmed.slice(start, index);
      if (index < trimmed.length && trimmed[index] === '"') index += 1;
    } else {
      const start = index;
      while (index < trimmed.length && !/\s/.test(trimmed[index]!)) index += 1;
      token = trimmed.slice(start, index);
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

  const semanticText = positiveText
    .map((term) => term.raw)
    .filter((text) => !/^#?\d+$/.test(text))
    .join(' ')
    .trim();

  return {
    raw: trimmed,
    positiveText,
    negativeText,
    qualifiers,
    semanticText,
    isEmpty: positiveText.length === 0 && negativeText.length === 0 && qualifiers.length === 0,
  };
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

function matchesQualifier(pull: PullRequest, qualifier: Qualifier, isStacked: boolean): boolean {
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
    case 'is':
      matched = matchesIsFlag(pull, qualifier.value, isStacked);
      break;
    case 'has':
      matched = matchesHasFlag(pull, qualifier.value, isStacked);
      break;
    default:
      matched = qualifier.key satisfies never;
  }
  return qualifier.negated ? !matched : matched;
}

function termInHaystack(term: TextTerm, haystack: string, compactHaystack: string): boolean {
  if (haystack.includes(term.raw)) return true;
  if (!term.quoted && term.compact.length >= 3 && compactHaystack.includes(term.compact)) return true;
  return false;
}

/** Pull metadata + optional body excerpt combined into searchable lowercase text. */
function searchHaystacks(pull: PullRequest): { meta: string; full: string; compactMeta: string; compactFull: string } {
  const meta = `${pull.title} ${pull.repository.nameWithOwner} #${pull.number} ${pull.author?.login ?? ''} ${pull.headRefName} ${pull.baseRefName}`.toLowerCase();
  const excerpt = pull.bodyExcerpt?.toLowerCase() ?? '';
  const full = excerpt === '' ? meta : `${meta} ${excerpt}`;
  return { meta, full, compactMeta: compactText(meta), compactFull: compactText(full) };
}

/** Hard constraints (qualifiers and `-excluded` terms) that must pass even when Jev adds a semantic hit. */
export function passesHardConstraints(pull: PullRequest, query: FilterQuery, isStacked = false): boolean {
  if (query.qualifiers.some((qualifier) => !matchesQualifier(pull, qualifier, isStacked))) return false;
  if (query.negativeText.length === 0) return true;
  const { full, compactFull } = searchHaystacks(pull);
  return query.negativeText.every((term) => !termInHaystack(term, full, compactFull));
}

export type LocalMatchStrength = 0 | 1 | 2;

/**
 * Evaluates a parsed query locally against one PR:
 * - `2`: strong hit (all positive terms match in title / repo / branch / author / #number)
 * - `1`: body-excerpt hit (all positive terms match once the PR body excerpt is included)
 * - `0`: no local match
 */
export function localMatchStrength(pull: PullRequest, query: FilterQuery, isStacked = false): LocalMatchStrength {
  if (query.isEmpty) return 2;
  if (!passesHardConstraints(pull, query, isStacked)) return 0;
  if (query.positiveText.length === 0) return 2;
  const { meta, full, compactMeta, compactFull } = searchHaystacks(pull);
  if (query.positiveText.every((term) => termInHaystack(term, meta, compactMeta))) return 2;
  if (query.positiveText.every((term) => termInHaystack(term, full, compactFull))) return 1;
  return 0;
}

/** Highlights positive text tokens inside an already-plain PR title string, returning escaped HTML. */
export function highlightTitleHtml(title: string, query: FilterQuery, escapeHtml: (text: string) => string): string {
  const needles = [...new Set(query.positiveText.map((term) => term.raw).filter((term) => term.length >= 2 && !/^#?\d+$/.test(term)))];
  if (needles.length === 0) return escapeHtml(title);
  needles.sort((left, right) => right.length - left.length);
  const pattern = new RegExp(`(${needles.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return title
    .split(pattern)
    .map((part, index) => (index % 2 === 1 ? `<mark class="filter-hit">${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}
