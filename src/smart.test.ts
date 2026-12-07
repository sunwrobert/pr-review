import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { isReady, matchesSmartFilter, sortPulls } from './smart';

const NOW = Date.parse('2026-09-26T12:00:00Z');

function pull(overrides: Partial<PullRequest>): PullRequest {
  return {
    id: overrides.id ?? 'id',
    number: 1,
    title: 't',
    url: 'https://github.com/o/r/pull/1',
    isDraft: false,
    createdAt: '2026-09-20T00:00:00Z',
    updatedAt: '2026-09-26T10:00:00Z',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    headRefName: 'h',
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    author: null,
    repository: { nameWithOwner: 'o/r' },
    checkState: 'SUCCESS',
    queueEntry: null,
    ...overrides,
  };
}

describe('isReady', () => {
  test('approved, green, and clean (or unstable with only optional check failures) is ready', () => {
    expect(isReady(pull({}))).toBe(true);
    expect(isReady(pull({ mergeStateStatus: 'UNSTABLE', checkState: 'FAILURE', failingRequired: [], failingOptional: 1 }))).toBe(true);
  });

  test('unapproved, failing required checks, conflicts, drafts, blocked rules and change requests are not ready', () => {
    expect(isReady(pull({ reviewDecision: null }))).toBe(false);
    expect(isReady(pull({ reviewDecision: 'REVIEW_REQUIRED' }))).toBe(false);
    expect(isReady(pull({ checkState: 'FAILURE' }))).toBe(false);
    expect(isReady(pull({ mergeStateStatus: 'UNSTABLE', checkState: 'FAILURE', failingRequired: ['typecheck'] }))).toBe(false);
    expect(isReady(pull({ mergeable: 'CONFLICTING' }))).toBe(false);
    expect(isReady(pull({ isDraft: true }))).toBe(false);
    expect(isReady(pull({ mergeStateStatus: 'BLOCKED' }))).toBe(false);
    expect(isReady(pull({ reviewDecision: 'CHANGES_REQUESTED' }))).toBe(false);
  });
});

describe('matchesSmartFilter', () => {
  test('small uses total changed lines and recent uses the last update', () => {
    expect(matchesSmartFilter(pull({ additions: 100, deletions: 50 }), 'small', NOW)).toBe(true);
    expect(matchesSmartFilter(pull({ additions: 100, deletions: 51 }), 'small', NOW)).toBe(false);
    expect(matchesSmartFilter(pull({ updatedAt: '2026-09-24T13:00:00Z' }), 'recent', NOW)).toBe(true);
    expect(matchesSmartFilter(pull({ updatedAt: '2026-09-24T11:00:00Z' }), 'recent', NOW)).toBe(false);
  });
});

describe('sortPulls smart', () => {
  test('ready small recent first, blocked last', () => {
    const readySmall = pull({ id: 'ready-small' });
    const readyLarge = pull({ id: 'ready-large', additions: 4_000 });
    const failing = pull({ id: 'failing', checkState: 'FAILURE' });
    const conflicted = pull({ id: 'conflicted', mergeable: 'CONFLICTING' });
    const order = sortPulls([conflicted, failing, readyLarge, readySmall], 'smart', NOW).map((item) => item.id);
    expect(order).toEqual(['ready-small', 'ready-large', 'failing', 'conflicted']);
  });
});

describe('sortPulls smart with AI scores', () => {
  test('AI readiness reorders ready pulls, hard blockers still sink', () => {
    const cleanButRisky = pull({ id: 'risky', additions: 20 });
    const reviewedLarge = pull({ id: 'reviewed', additions: 2_000 });
    const failing = pull({ id: 'failing', checkState: 'FAILURE' });
    const scores: Record<string, number> = { risky: 0.2, reviewed: 0.8, failing: 0.95 };
    const order = sortPulls([cleanButRisky, failing, reviewedLarge], 'smart', NOW, (item) => scores[item.id]).map((item) => item.id);
    expect(order).toEqual(['reviewed', 'risky', 'failing']);
  });

  test('falls back to rule-based score for pulls without an AI score', () => {
    const small = pull({ id: 'small' });
    const large = pull({ id: 'large', additions: 4_000 });
    expect(sortPulls([large, small], 'smart', NOW, () => undefined).map((item) => item.id)).toEqual(['small', 'large']);
  });

  test('high AI readiness boosts a Ready PR above unscored Ready PRs, and unqueued Ready PRs always outrank queued or rejected ones', () => {
    const readyScoredHigh = pull({ id: 'ready-ai-high', additions: 100 });
    const readyUnscored = pull({ id: 'ready-unscored', additions: 100 });
    const readyScoredLow = pull({ id: 'ready-ai-low', additions: 100 });
    const queuedHigh = pull({ id: 'queued', queueEntry: { position: 0, state: 'AWAITING_CHECKS' } });
    const changesRequested = pull({ id: 'changes', reviewDecision: 'CHANGES_REQUESTED' });
    const staleReady = pull({ id: 'stale', additions: 100, updatedAt: '2026-08-01T10:00:00Z' });
    const scores: Record<string, number> = { 'ready-ai-high': 0.9, 'ready-ai-low': 0.25, queued: 0.95, changes: 0.95 };
    const order = sortPulls(
      [changesRequested, queuedHigh, staleReady, readyScoredLow, readyUnscored, readyScoredHigh],
      'smart',
      NOW,
      (item) => scores[item.id],
    ).map((item) => item.id);
    expect(order).toEqual(['ready-ai-high', 'ready-unscored', 'stale', 'ready-ai-low', 'queued', 'changes']);
  });
});
