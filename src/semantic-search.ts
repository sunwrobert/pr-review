import { invoke } from '@tauri-apps/api/core';
import type { PullRequest } from './github';
import { isReady } from './smart';
import { prStatus } from './status';

interface NoulAnswer {
  type: 'noul';
  noul: number;
}

interface SystemOneResponse {
  answers?: Record<string, NoulAnswer>;
  error?: { message?: string };
}

/** <= 32 so every Decisions provider (OpenAI, Respan, Tev1) accepts the batch without rejecting on question count. */
export const SEMANTIC_BATCH_SIZE = 24;
/** High precision floor so AI rescue only surfaces clearly relevant PRs when local search found nothing. */
export const SEMANTIC_MATCH_THRESHOLD = 0.75;
const SEMANTIC_MAX_CANDIDATES = 120;
const SEMANTIC_CONCURRENCY = 4;
const MAX_TITLE_CHARS = 140;
const MAX_EXCERPT_CHARS = 220;
const MAX_FILES_LISTED = 6;
const CACHE_LIMIT = 30;

const cache = new Map<string, Map<string, number>>();

function clip(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function ageLabel(updatedAt: string): string {
  const hours = Math.max(0, (Date.now() - Date.parse(updatedAt)) / 3_600_000);
  if (hours < 1) return '<1h ago';
  if (hours < 24) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function describePull(pull: PullRequest): string {
  const title = clip(pull.title, MAX_TITLE_CHARS);
  const branch = pull.headRefName.replace(/^[^/]+\//, '').replace(/^\d+-/, '').replace(/[-_/]+/g, ' ');
  const status = isReady(pull) ? 'ready to merge' : prStatus(pull).label.toLowerCase();
  const parts = [
    `#${pull.number} ${title}`,
    `repo: ${pull.repository.nameWithOwner}`,
    `branch: ${branch}`,
    `status: ${status}`,
    `size: +${pull.additions}/-${pull.deletions} (${pull.changedFiles}f)`,
    `updated: ${ageLabel(pull.updatedAt)}`,
  ];
  if (pull.author?.login != null) parts.push(`author: ${pull.author.login}`);
  if ((pull.openThreads ?? 0) > 0) parts.push(`open threads: ${pull.openThreads}`);
  if (pull.filePaths != null && pull.filePaths.length > 0) {
    parts.push(`files: ${pull.filePaths.slice(0, MAX_FILES_LISTED).join(', ')}`);
  }
  if (pull.bodyExcerpt != null && pull.bodyExcerpt.trim() !== '') {
    parts.push(`summary: ${clip(pull.bodyExcerpt, MAX_EXCERPT_CHARS)}`);
  }
  return parts.join(' | ');
}

/**
 * Prioritizes candidates that share any word fragment with the query (and most recently updated first)
 * so the highest-likelihood matches stream back in the first 1-2 batches.
 */
function orderCandidatesForQuery(query: string, pulls: readonly PullRequest[]): PullRequest[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
  if (tokens.length === 0) return [...pulls];
  return [...pulls].sort((left, right) => {
    const overlap = (pull: PullRequest): number => {
      const hay = `${pull.title} ${pull.repository.nameWithOwner} ${pull.headRefName} ${(pull.filePaths ?? []).join(' ')} ${pull.bodyExcerpt ?? ''}`.toLowerCase();
      return tokens.reduce((count, token) => count + (hay.includes(token) ? 1 : 0), 0);
    };
    const delta = overlap(right) - overlap(left);
    if (delta !== 0) return delta;
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  });
}

/**
 * Builds a provider-portable `/api/v1/systemone` request: plain-string `state`, plain-string `instructions`,
 * plain-string `criteria`, and <= 24 questions so OpenAI, Respan and Tev1 all accept it cleanly.
 */
export function buildSemanticBatchRequest(query: string, batch: readonly PullRequest[]): string {
  const lines = batch.map((pull, index) => `p${index}: ${describePull(pull)}`).join('\n');
  const state = `Search query: ${query}\n\nPull requests:\n${lines}`;
  const questions = Object.fromEntries(
    batch.map((_, index) => [
      `p${index}`,
      {
        type: 'noul',
        instructions: `Is pull request p${index} a strong match for what a developer searching for "${query}" wants to find? Consider topic, product area, synonyms, touched files, summary, AND any status/size/repo intent in the query (for example "ready", "failing", "small", "draft", or a repo name).`,
        criteria: {
          true: `Pull request p${index} clearly satisfies "${query}"`,
          false: `Pull request p${index} is unrelated, only loosely related, or violates status/repo criteria in "${query}"`,
        },
      },
    ]),
  );
  return JSON.stringify({ model: 'jev-latest', state, questions });
}

export async function semanticMatches(
  query: string,
  pulls: readonly PullRequest[],
  signal: AbortSignal,
  onBatch?: (scores: Map<string, number>) => void,
): Promise<Map<string, number>> {
  const key = `${query.toLowerCase()}::${pulls.map((pull) => `${pull.id}:${pull.updatedAt}:${pull.bodyExcerpt == null ? 0 : 1}:${pull.filePaths?.length ?? 0}`).join(',')}`;
  const cached = cache.get(key);
  if (cached != null) {
    onBatch?.(new Map(cached));
    return cached;
  }
  const scores = new Map<string, number>();
  if (pulls.length === 0) return scores;

  const ordered = orderCandidatesForQuery(query, pulls).slice(0, SEMANTIC_MAX_CANDIDATES);
  const batches = Array.from({ length: Math.ceil(ordered.length / SEMANTIC_BATCH_SIZE) }, (_, index) => ordered.slice(index * SEMANTIC_BATCH_SIZE, (index + 1) * SEMANTIC_BATCH_SIZE));
  const work = [...batches];
  let successes = 0;
  let firstError: Error | null = null;

  const worker = async (): Promise<void> => {
    for (let batch = work.shift(); batch != null; batch = work.shift()) {
      if (signal.aborted) return;
      try {
        const request = buildSemanticBatchRequest(query, batch);
        const response: SystemOneResponse = JSON.parse(await invoke<string>('readiness', { request }));
        if (response.answers == null) throw new Error(response.error?.message ?? 'Jev returned no answers');
        if (signal.aborted) return;
        batch.forEach((pull, index) => {
          const answer = response.answers?.[`p${index}`];
          if (answer?.type === 'noul') scores.set(pull.id, answer.noul);
        });
        successes += 1;
        onBatch?.(new Map(scores));
      } catch (error) {
        if (firstError == null) firstError = error instanceof Error ? error : new Error(String(error));
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(SEMANTIC_CONCURRENCY, batches.length) }, worker));

  if (signal.aborted) return scores;
  if (successes === 0 && firstError != null) throw firstError;
  if (successes === batches.length) {
    cache.set(key, scores);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
  }
  return scores;
}

export function isSemanticMatch(score: number | undefined): boolean {
  return score != null && score >= SEMANTIC_MATCH_THRESHOLD;
}
