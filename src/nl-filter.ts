import { invoke } from '@tauri-apps/api/core';
import { DECISIONS_FAST_MODEL, EXTRACTIONS_MODEL } from './readiness';

export interface TranslatedFilter {
  query: string;
  explanation: string;
}

interface ClairicTextAnswer {
  type: 'text';
  value: string | null;
  p_null?: number;
  confidence?: number;
}

interface ClairicNumberAnswer {
  type: 'number' | 'duration';
  value: number | null;
  p_null?: number;
  confidence?: number;
}

interface ClairicListAnswer {
  type: 'list';
  value: (string | number)[] | null;
  confidences?: number[];
  p_null?: number;
}

type ClairicAnswer = ClairicTextAnswer | ClairicNumberAnswer | ClairicListAnswer;

export interface ClairicFilterResponse {
  answers?: Record<string, ClairicAnswer>;
  error?: { message?: string };
}

interface ClefNoulAnswer {
  type: 'noul';
  noul: number;
}

export interface ClefIntentResponse {
  answers?: Record<string, ClefNoulAnswer>;
  error?: { message?: string };
}

const CLEF_INTENT_THRESHOLD = 0.7;
const CACHE_LIMIT = 40;
const cache = new Map<string, TranslatedFilter>();

/** Builds a Cloudflare Clairic `/api/alpha/extractions` request for typed filter slots (0 output tokens). */
export function buildClairicFilterRequest(rawQuery: string, repos: readonly string[]): string {
  const repoList = repos.length > 0 ? ` Available repository names: ${repos.join(', ')}.` : '';
  return JSON.stringify({
    model: EXTRACTIONS_MODEL,
    state: rawQuery,
    fields: {
      repo: { type: 'text', instructions: `Repository name to filter by if explicitly mentioned.${repoList}`, null_threshold: 0.45 },
      author: { type: 'text', instructions: 'GitHub author username or name to filter by if mentioned.', null_threshold: 0.45 },
      file_path: { type: 'text', instructions: 'File path, filename, or folder name mentioned in the search.', null_threshold: 0.45 },
      include_keywords: {
        type: 'list',
        items: 'text',
        instructions: 'Specific topic, product area, or code keywords the PR must match (omit generic words like "pr", "prs", "pull request", "show", "find", and omit repo names, statuses, sizes, and dates).',
        null_threshold: 0.5,
      },
      exclude_keywords: {
        type: 'list',
        items: 'text',
        instructions: 'Keywords or topics explicitly excluded (after "not", "without", "except", "no", or "-").',
        null_threshold: 0.45,
      },
      max_lines: { type: 'number', integer: true, instructions: 'Maximum lines changed if an upper bound is requested (e.g. "under 200 lines" -> 200).', null_threshold: 0.45 },
      min_lines: { type: 'number', integer: true, instructions: 'Minimum lines changed if a lower bound is requested (e.g. "over 500 lines" -> 500).', null_threshold: 0.45 },
      max_age_hours: { type: 'duration', unit: 'hours', instructions: 'Maximum age / recency window if requested (e.g. "today" -> 24, "last 2 days" -> 48, "this week" -> 168).', null_threshold: 0.45 },
      min_age_hours: { type: 'duration', unit: 'hours', instructions: 'Minimum age if looking for older/stale PRs (e.g. "older than 7 days" -> 168).', null_threshold: 0.45 },
    },
  });
}

const STATUS_INTENTS = [
  ['is_ready', 'is:ready', 'The user wants PRs that are ready to merge / green and approved'],
  ['is_draft', 'is:draft', 'The user wants draft PRs'],
  ['not_draft', '-is:draft', 'The user explicitly wants to exclude draft PRs'],
  ['is_failing', 'is:failing', 'The user wants PRs with failing CI or broken checks'],
  ['is_conflict', 'is:conflict', 'The user wants PRs with merge conflicts'],
  ['is_queued', 'is:queued', 'The user wants PRs currently in the merge queue'],
  ['is_approved', 'is:approved', 'The user wants approved PRs'],
  ['is_unapproved', 'is:unapproved', 'The user wants unapproved PRs or PRs still needing review'],
  ['is_stacked', 'is:stacked', 'The user wants stacked PRs'],
  ['is_small', 'is:small', 'The user wants small PRs / tiny diffs'],
  ['has_threads', 'has:threads', 'The user wants PRs with open/unresolved review threads or comments'],
] as const;

/** Builds a Cloudflare Clef Flash `/api/alpha/decisions` request to detect boolean status qualifiers in parallel with Clairic. */
export function buildClefIntentRequest(rawQuery: string): string {
  const questions = Object.fromEntries(
    STATUS_INTENTS.map(([id, , description]) => [
      id,
      {
        type: 'noul',
        instructions: `Does the pull request search query ask for this filter? ${description}.`,
        criteria: { true: 'Yes, the search query asks for this status filter', false: 'No, the search query does not ask for this status filter' },
      },
    ]),
  );
  return JSON.stringify({ model: DECISIONS_FAST_MODEL, state: `Search query: ${rawQuery}`, questions });
}

function cleanToken(value: string): string {
  const trimmed = value.trim().replace(/^["']+|["']+$/g, '');
  if (trimmed === '') return '';
  return /\s/.test(trimmed) ? `"${trimmed}"` : trimmed;
}

function matchKnownRepo(extracted: string, repos: readonly string[]): string {
  const lower = extracted.trim().toLowerCase();
  const exact = repos.find((repo) => repo.toLowerCase() === lower);
  if (exact != null) return exact.toLowerCase();
  const contains = repos.find((repo) => repo.toLowerCase().includes(lower) || lower.includes(repo.toLowerCase()));
  return (contains ?? lower).replace(/\s+/g, '');
}

/** Assembles Clairic's extracted typed fields + Clef Flash's status flags into our exact deterministic filter syntax. */
export function assembleExtractedFilter(
  clairic: ClairicFilterResponse,
  clef: ClefIntentResponse,
  repos: readonly string[],
): TranslatedFilter {
  const parts: string[] = [];
  const answers = clairic.answers ?? {};
  const intents = clef.answers ?? {};

  const textOf = (key: string): string | null => {
    const answer = answers[key];
    return answer?.type === 'text' && typeof answer.value === 'string' && answer.value.trim() !== '' ? answer.value.trim() : null;
  };
  const numberOf = (key: string): number | null => {
    const answer = answers[key];
    return (answer?.type === 'number' || answer?.type === 'duration') && typeof answer.value === 'number' && Number.isFinite(answer.value) && answer.value > 0
      ? answer.value
      : null;
  };
  const listOf = (key: string): string[] => {
    const answer = answers[key];
    if (answer?.type !== 'list' || !Array.isArray(answer.value)) return [];
    return answer.value.map((item) => String(item).trim()).filter(Boolean);
  };

  const repo = textOf('repo');
  const resolvedRepo = repo == null ? null : matchKnownRepo(repo, repos);
  if (resolvedRepo != null && resolvedRepo !== '') parts.push(`repo:${resolvedRepo}`);

  const author = textOf('author');
  if (author != null) parts.push(`author:${author.replace(/^@/, '').replace(/\s+/g, '')}`);

  const filePath = textOf('file_path');
  if (filePath != null) parts.push(`file:${filePath.replace(/\s+/g, '')}`);

  for (const [id, qualifier] of STATUS_INTENTS) {
    const answer = intents[id];
    if (answer?.type === 'noul' && answer.noul >= CLEF_INTENT_THRESHOLD) parts.push(qualifier);
  }

  const maxLines = numberOf('max_lines');
  if (maxLines != null) parts.push(`lines:<=${Math.round(maxLines)}`);

  const minLines = numberOf('min_lines');
  if (minLines != null) parts.push(`lines:>=${Math.round(minLines)}`);

  const maxAgeHours = numberOf('max_age_hours');
  if (maxAgeHours != null) parts.push(`age:<=${Math.max(1, Math.round(maxAgeHours))}h`);

  const minAgeHours = numberOf('min_age_hours');
  if (minAgeHours != null) parts.push(`age:>=${Math.max(1, Math.round(minAgeHours))}h`);

  const statusWords = new Set(['ready', 'draft', 'drafts', 'failing', 'failed', 'conflict', 'conflicts', 'queued', 'approved', 'unapproved', 'stacked', 'small', 'pr', 'prs', 'pull', 'pulls']);
  for (const keyword of listOf('include_keywords')) {
    const lower = keyword.toLowerCase();
    if (lower === resolvedRepo || statusWords.has(lower)) continue;
    const formatted = cleanToken(keyword);
    if (formatted !== '') parts.push(formatted);
  }

  for (const excluded of listOf('exclude_keywords')) {
    const lower = excluded.toLowerCase();
    if (lower === 'draft' || lower === 'drafts') {
      if (!parts.includes('-is:draft')) parts.push('-is:draft');
      continue;
    }
    const formatted = cleanToken(excluded);
    if (formatted !== '') parts.push(`-${formatted}`);
  }

  const unique = [...new Set(parts)];
  const query = unique.join(' ');
  return { query, explanation: query === '' ? '' : 'Clairic + Clef' };
}

/** Translates natural-language filter intent via Cloudflare Clairic (typed extraction) + Clef Flash (status intent) in parallel. */
export async function translateNaturalFilter(rawQuery: string, repos: readonly string[]): Promise<TranslatedFilter> {
  const key = `${rawQuery.toLowerCase()}::${repos.join(',')}`;
  const cached = cache.get(key);
  if (cached != null) return cached;
  const [clairicRaw, clefRaw] = await Promise.all([
    invoke<string>('extractions', { request: buildClairicFilterRequest(rawQuery, repos) }),
    invoke<string>('readiness', { request: buildClefIntentRequest(rawQuery) }),
  ]);
  const clairic = JSON.parse(clairicRaw) as ClairicFilterResponse;
  const clef = JSON.parse(clefRaw) as ClefIntentResponse;
  if (clairic.answers == null && clef.answers == null) {
    throw new Error(clairic.error?.message ?? clef.error?.message ?? 'Clairic/Clef returned no answers');
  }
  const result = assembleExtractedFilter(clairic, clef, repos);
  cache.set(key, result);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
  return result;
}
