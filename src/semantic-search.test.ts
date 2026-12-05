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

describe('buildSemanticBatchRequest (Clairic)', () => {
  test('emits a single Clairic list-of-number extraction field over up to 60 PRs', () => {
    expect(SEMANTIC_BATCH_SIZE).toBe(60);
    const raw = buildSemanticBatchRequest('ready billing retries', [
      samplePull(6315, 'fix: webhook backoff', {
        bodyExcerpt: 'Retries Stripe 429s during checkout',
        filePaths: ['services/cfw-frontend-api/src/stripe.ts'],
      }),
      samplePull(6316, 'docs: update README', { isDraft: true }),
    ]);
    const parsed = JSON.parse(raw) as { model: string; state: string; fields: { matching_pr_numbers: { type: string; items: string; instructions: string } } };
    expect(parsed.model).toBe('cloudflare/clairic');
    expect(parsed.state).toContain('#6315 fix: webhook backoff');
    expect(parsed.state).toContain('status: ready to merge');
    expect(parsed.state).toContain('files: services/cfw-frontend-api/src/stripe.ts');
    expect(parsed.state).toContain('Retries Stripe 429s during checkout');
    expect(parsed.fields.matching_pr_numbers.type).toBe('list');
    expect(parsed.fields.matching_pr_numbers.items).toBe('number');
  });

  test('isSemanticMatch uses the calibrated threshold', () => {
    expect(isSemanticMatch(undefined)).toBe(false);
    expect(isSemanticMatch(SEMANTIC_MATCH_THRESHOLD - 0.01)).toBe(false);
    expect(isSemanticMatch(SEMANTIC_MATCH_THRESHOLD)).toBe(true);
    expect(isSemanticMatch(0.92)).toBe(true);
  });
});
