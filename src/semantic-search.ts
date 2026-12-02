import { invoke } from '@tauri-apps/api/core';
import type { PullRequest } from './github';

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
const MATCH_THRESHOLD = 0.5;
const MAX_TITLE_CHARS = 140;
const MAX_EXCERPT_CHARS = 240;
const CACHE_LIMIT = 30;

const cache = new Map<string, Map<string, number>>();

function clip(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function describePull(pull: PullRequest): string {
  const title = clip(pull.title, MAX_TITLE_CHARS);
  const branch = pull.headRefName.replace(/^[^/]+\//, '').replace(/^\d+-/, '').replace(/[-_/]+/g, ' ');
  const parts = [`#${pull.number} ${title}`, `repo: ${pull.repository.nameWithOwner}`, `branch: ${branch}`];
  if (pull.author?.login != null) parts.push(`author: ${pull.author.login}`);
  if (pull.bodyExcerpt != null && pull.bodyExcerpt.trim() !== '') parts.push(`summary: ${clip(pull.bodyExcerpt, MAX_EXCERPT_CHARS)}`);
  return parts.join(' | ');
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
        instructions: `Is pull request p${index} relevant to what a developer searching for "${query}" wants to find? Match topics, product areas, synonyms, abbreviations, and issues described in its title, branch, repository, or summary.`,
        criteria: {
          true: `Pull request p${index} clearly relates to "${query}"`,
          false: `Pull request p${index} is unrelated or only tangentially related to "${query}"`,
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
  const key = `${query.toLowerCase()}::${pulls.map((pull) => `${pull.id}:${pull.updatedAt}:${pull.bodyExcerpt == null ? 0 : 1}`).join(',')}`;
  const cached = cache.get(key);
  if (cached != null) {
    onBatch?.(new Map(cached));
    return cached;
  }
  const scores = new Map<string, number>();
  if (pulls.length === 0) return scores;

  const batches = Array.from({ length: Math.ceil(pulls.length / SEMANTIC_BATCH_SIZE) }, (_, index) => pulls.slice(index * SEMANTIC_BATCH_SIZE, (index + 1) * SEMANTIC_BATCH_SIZE));
  let successes = 0;
  let firstError: Error | null = null;

  await Promise.allSettled(
    batches.map(async (batch) => {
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
    }),
  );

  if (signal.aborted) return scores;
  if (successes === 0 && firstError != null) throw firstError;
  if (successes === batches.length) {
    cache.set(key, scores);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
  }
  return scores;
}

export function isSemanticMatch(score: number | undefined): boolean {
  return score != null && score >= MATCH_THRESHOLD;
}
