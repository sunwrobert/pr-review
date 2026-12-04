import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { buildSemanticBatchRequest, isSemanticMatch, SEMANTIC_BATCH_SIZE, SEMANTIC_MATCH_THRESHOLD } from './semantic-search';

function samplePull(number: number, title: string, extra: Partial<PullRequest> = {}): PullRequest {
  return {
    id: `PR_${number}`,
    number,
    title,
    url: `https://github.com/o/r/pull/${number}`,
    isDraft: false,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    additions: 10,
    deletions: 5,
    changedFiles: 1,
    headRefName: `devin/fix-${number}`,
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    author: { login: 'sunwrobert', avatarUrl: '' },
    repository: { nameWithOwner: 'OpenRouterTeam/openrouter-web' },
    checkState: 'SUCCESS',
    queueEntry: null,
    stack: null,
    ...extra,
  };
}

describe('buildSemanticBatchRequest', () => {
  test('emits plain-string state with status, size, files and summary plus plain-string instructions/criteria', () => {
    expect(SEMANTIC_BATCH_SIZE).toBeLessThanOrEqual(32);
    const raw = buildSemanticBatchRequest('ready billing retries', [
      samplePull(1, 'fix: webhook backoff', {
        bodyExcerpt: 'Retries Stripe 429s during checkout',
        filePaths: ['services/cfw-frontend-api/src/stripe.ts'],
      }),
      samplePull(2, 'docs: update README', { isDraft: true }),
    ]);
    const parsed = JSON.parse(raw) as { model: string; state: unknown; questions: Record<string, { type: string; instructions: unknown; criteria: { true: unknown; false: unknown } }> };
    expect(parsed.model).toBe('jev-latest');
    expect(typeof parsed.state).toBe('string');
    const state = parsed.state as string;
    expect(state).toContain('status: ready to merge');
    expect(state).toContain('files: services/cfw-frontend-api/src/stripe.ts');
    expect(state).toContain('Retries Stripe 429s during checkout');
    expect(state).toContain('status: draft');
    expect(Object.keys(parsed.questions)).toEqual(['p0', 'p1']);
    for (const q of Object.values(parsed.questions)) {
      expect(q.type).toBe('noul');
      expect(typeof q.instructions).toBe('string');
      expect(typeof q.criteria.true).toBe('string');
      expect(typeof q.criteria.false).toBe('string');
    }
  });

  test('isSemanticMatch uses the calibrated threshold', () => {
    expect(isSemanticMatch(undefined)).toBe(false);
    expect(isSemanticMatch(SEMANTIC_MATCH_THRESHOLD - 0.01)).toBe(false);
    expect(isSemanticMatch(SEMANTIC_MATCH_THRESHOLD)).toBe(true);
    expect(isSemanticMatch(0.92)).toBe(true);
  });
});
