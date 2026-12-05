import { invoke } from '@tauri-apps/api/core';
import type { PullRequest } from './github';
import { EXTRACTIONS_MODEL } from './readiness';
import { isReady } from './smart';
import { prStatus } from './status';

interface ClairicListResponse {
  answers?: {
    matching_pr_numbers?: {
      type: 'list';
      value: (string | number)[] | null;
      confidences?: number[];
      p_null?: number;
    };
  };
  error?: { message?: string };
}

/** 60 PRs per single Clairic extraction pass (120 PRs in just 2 requests, 0 output tokens). */
export const SEMANTIC_BATCH_SIZE = 60;
export const SEMANTIC_MATCH_THRESHOLD = 0.7;
const SEMANTIC_MAX_CANDIDATES = 120;
const SEMANTIC_CONCURRENCY = 2;
const MAX_TITLE_CHARS = 120;
const MAX_EXCERPT_CHARS = 180;
const MAX_FILES_LISTED = 5;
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
  const parts = [`#${pull.number} ${title}`, `repo: ${pull.repository.nameWithOwner}`, `branch: ${branch}`, `status: ${status}`, `size: +${pull.additions}/-${pull.deletions}`, `updated: ${ageLabel(pull.updatedAt)}`];
  if (pull.filePaths != null && pull.filePaths.length > 0) parts.push(`files: ${pull.filePaths.slice(0, MAX_FILES_LISTED).join(', ')}`);
  if (pull.bodyExcerpt != null && pull.bodyExcerpt.trim() !== '') parts.push(`summary: ${clip(pull.bodyExcerpt, MAX_EXCERPT_CHARS)}`);
  return parts.join(' | ');
}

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
 * Builds a single Cloudflare Clairic `/api/alpha/extractions` request that extracts the list of matching PR numbers
 * (with per-item confidences) across an entire 60-PR batch in one call with 0 output tokens.
 */
export function buildSemanticBatchRequest(query: string, batch: readonly PullRequest[]): string {
  const lines = batch.map(describePull).join('\n');
  const state = `Developer search query: ${query}\n\nPull requests:\n${lines}`;
  return JSON.stringify({
    model: EXTRACTIONS_MODEL,
    state,
    fields: {
      matching_pr_numbers: {
        type: 'list',
        items: 'number',
        instructions: `Extract ONLY the PR numbers (the integer after #) that clearly match the developer's search "${query}" by topic, product area, synonyms, touched files, summary, or status/size intent. Return null if none clearly match.`,
        null_threshold: 0.5,
      },
    },
  });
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
        const byNumber = new Map(batch.map((pull) => [pull.number, pull]));
        const request = buildSemanticBatchRequest(query, batch);
        const response: ClairicListResponse = JSON.parse(await invoke<string>('extractions', { request }));
        const answer = response.answers?.matching_pr_numbers;
        if (answer == null) throw new Error(response.error?.message ?? 'Clairic returned no answers');
        if (signal.aborted) return;
        const numbers = answer.value ?? [];
        numbers.forEach((rawNum, index) => {
          const pull = byNumber.get(Math.round(Number(rawNum)));
          if (pull == null) return;
          const confidence = answer.confidences?.[index] ?? 0.85;
          scores.set(pull.id, Math.max(scores.get(pull.id) ?? 0, confidence));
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
