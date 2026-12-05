import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { groupPullsBy, nextGroupMode, parseGroupMode } from './grouping';

function makePull(number: number, overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id: `PR_${number}`,
    number,
    title: `feat: change ${number}`,
    url: `https://github.com/OpenRouterTeam/openrouter-web/pull/${number}`,
    isDraft: false,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T11:00:00Z',
    additions: 20,
    deletions: 5,
    changedFiles: 2,
    headRefName: `feat/${number}`,
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    author: { login: 'sunwrobert', avatarUrl: '' },
    repository: { nameWithOwner: 'OpenRouterTeam/openrouter-web' },
    checkState: 'SUCCESS',
    queueEntry: null,
    stack: null,
    ...overrides,
  };
}

describe('deterministic grouping', () => {
  test('cycles modes cleanly and migrates legacy localStorage values', () => {
    expect(nextGroupMode('off')).toBe('repo');
    expect(nextGroupMode('repo')).toBe('area');
    expect(nextGroupMode('area')).toBe('status');
    expect(nextGroupMode('status')).toBe('off');
    expect(parseGroupMode('1')).toBe('repo');
    expect(parseGroupMode('0')).toBe('off');
    expect(parseGroupMode('area')).toBe('area');
  });

  test('groups by repo across all PRs with largest repos first', () => {
    const pulls = [
      makePull(1, { repository: { nameWithOwner: 'OpenRouterIncubator/ori' } }),
      makePull(2, { repository: { nameWithOwner: 'OpenRouterTeam/openrouter-web' } }),
      makePull(3, { repository: { nameWithOwner: 'OpenRouterIncubator/ori' } }),
      makePull(4, { repository: { nameWithOwner: 'OpenRouterTeam/agent-plugins' } }),
    ];
    const groups = groupPullsBy(pulls, 'repo');
    expect(groups.map((g) => g.label)).toEqual(['ori (2)', 'agent-plugins (1)', 'openrouter-web (1)']);
  });

  test('groups by area using non-primary repo, conventional scope, and touched package path', () => {
    const pulls = [
      makePull(1, { repository: { nameWithOwner: 'OpenRouterIncubator/ori' }, title: 'fix(desktop): popover' }),
      makePull(2, { title: 'fix(mc): table overflow' }),
      makePull(3, { title: 'feat(mission-control): customer journey' }),
      makePull(4, { title: 'fix: empty response', filePaths: ['services/cfw-api/src/index.ts'] }),
    ];
    const groups = groupPullsBy(pulls, 'area', 'OpenRouterTeam/openrouter-web');
    expect(groups.map((g) => g.label)).toEqual(['mission-control (2)', 'cfw-api (1)', 'ori (1)']);
  });

  test('groups by actionable status order', () => {
    const pulls = [
      makePull(1, { isDraft: true }),
      makePull(2, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
      makePull(3), // Ready
      makePull(4, { queueEntry: { position: 0, state: 'AWAITING_CHECKS' } }),
    ];
    const groups = groupPullsBy(pulls, 'status');
    expect(groups.map((g) => g.label)).toEqual(['Ready (1)', 'In merge queue (1)', 'Conflicts (1)', 'Draft (1)']);
  });
});
