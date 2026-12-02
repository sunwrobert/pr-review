import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { highlightTitleHtml, localMatchStrength, parseFilterQuery, passesHardConstraints } from './filter-query';

function makePull(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id: 'PR_1',
    number: 54231,
    title: 'fix(cfw-frontend-api): handle Stripe webhook rate-limit retries',
    url: 'https://github.com/OpenRouterTeam/openrouter-web/pull/54231',
    isDraft: false,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T12:00:00Z',
    additions: 80,
    deletions: 20,
    changedFiles: 4,
    headRefName: 'devin/stripe-retry',
    headRefOid: 'abc123',
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    author: { login: 'sunwrobert', avatarUrl: '' },
    repository: { nameWithOwner: 'OpenRouterTeam/openrouter-web' },
    checkState: 'SUCCESS',
    queueEntry: null,
    stack: null,
    openThreads: 0,
    failingRequired: [],
    failingOptional: 0,
    bodyExcerpt: 'Adds exponential backoff when Stripe returns 429 during checkout.',
    ...overrides,
  };
}

describe('parseFilterQuery & localMatchStrength', () => {
  test('matches multi-word queries in any order and normalizes punctuation', () => {
    const pull = makePull();
    expect(localMatchStrength(pull, parseFilterQuery('fix stripe'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('stripe fix'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('ratelimit'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('cfwfrontendapi'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('stripe nonexistent'))).toBe(0);
  });

  test('matches PR body excerpt as a secondary hit', () => {
    const pull = makePull();
    expect(localMatchStrength(pull, parseFilterQuery('exponential checkout'))).toBe(1);
    expect(localMatchStrength(pull, parseFilterQuery('stripe 429'))).toBe(1);
  });

  test('supports quoted exact phrases and negation', () => {
    const pull = makePull();
    expect(localMatchStrength(pull, parseFilterQuery('"stripe webhook"'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('"webhook stripe"'))).toBe(0);
    expect(localMatchStrength(pull, parseFilterQuery('stripe -checkout'))).toBe(0);
    expect(localMatchStrength(pull, parseFilterQuery('stripe -docs'))).toBe(2);
  });

  test('supports GitHub-style qualifiers and keeps unknown prefixes as plain text', () => {
    const pull = makePull();
    expect(localMatchStrength(pull, parseFilterQuery('repo:openrouter-web author:sunw is:ready -is:draft'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('is:draft'))).toBe(0);
    expect(localMatchStrength(pull, parseFilterQuery('has:threads'))).toBe(0);
    expect(localMatchStrength(makePull({ openThreads: 2 }), parseFilterQuery('has:threads'))).toBe(2);
    expect(localMatchStrength(pull, parseFilterQuery('fix(cfw-frontend-api):'))).toBe(2);
  });

  test('passesHardConstraints blocks negated/qualifier mismatches even for semantic hits', () => {
    const draft = makePull({ isDraft: true });
    const q = parseFilterQuery('billing -is:draft');
    expect(q.semanticText).toBe('billing');
    expect(passesHardConstraints(draft, q)).toBe(false);
    expect(passesHardConstraints(makePull(), q)).toBe(true);
  });

  test('highlightTitleHtml marks matched tokens safely', () => {
    const escape = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = highlightTitleHtml('fix: handle <Stripe> webhook', parseFilterQuery('stripe webhook'), escape);
    expect(html).toBe('fix: handle &lt;<mark class="filter-hit">Stripe</mark>&gt; <mark class="filter-hit">webhook</mark>');
  });
});
