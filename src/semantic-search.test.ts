import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { buildSemanticBatchRequest, isSemanticMatch, SEMANTIC_BATCH_SIZE } from './semantic-search';

function samplePull(number: number, title: string, bodyExcerpt?: string): PullRequest {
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
    bodyExcerpt,
  };
}

describe('buildSemanticBatchRequest', () => {
  test('emits plain-string state, instructions and criteria accepted by all Decisions adapters', () => {
    expect(SEMANTIC_BATCH_SIZE).toBeLessThanOrEqual(32);
    const raw = buildSemanticBatchRequest('billing retries', [
      samplePull(1, 'fix: webhook backoff', 'Retries Stripe 429s during checkout'),
      samplePull(2, 'docs: update README'),
    ]);
    const parsed = JSON.parse(raw) as { model: string; state: unknown; questions: Record<string, { type: string; instructions: unknown; criteria: { true: unknown; false: unknown } }> };
    expect(parsed.model).toBe('jev-latest');
    expect(typeof parsed.state).toBe('string');
    expect(parsed.state as string).toContain('Retries Stripe 429s during checkout');
    expect(Object.keys(parsed.questions)).toEqual(['p0', 'p1']);
    for (const q of Object.values(parsed.questions)) {
      expect(q.type).toBe('noul');
      expect(typeof q.instructions).toBe('string');
      expect(typeof q.criteria.true).toBe('string');
      expect(typeof q.criteria.false).toBe('string');
    }
  });

  test('isSemanticMatch thresholds at 0.5', () => {
    expect(isSemanticMatch(undefined)).toBe(false);
    expect(isSemanticMatch(0.49)).toBe(false);
    expect(isSemanticMatch(0.5)).toBe(true);
    expect(isSemanticMatch(0.92)).toBe(true);
  });
});
