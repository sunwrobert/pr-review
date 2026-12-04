import { describe, expect, test } from 'bun:test';
import type { PullRequest } from './github';
import { evaluateLocalMatch, evaluateMatch, highlightTitleHtml, parseFilterQuery, passesHardConstraints } from './filter-query';

const NOW = Date.parse('2026-11-20T12:00:00Z');

function makePull(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id: 'PR_1',
    number: 54231,
    title: 'fix(cfw-frontend-api): handle Stripe webhook rate-limit retries',
    url: 'https://github.com/OpenRouterTeam/openrouter-web/pull/54231',
    isDraft: false,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T11:00:00Z',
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
    filePaths: ['services/cfw-frontend-api/src/routes/stripe-webhook.ts', 'packages/billing/src/retry.ts'],
    ...overrides,
  };
}

describe('filter relevance ranking', () => {
  test('ranks exact number > exact title phrase > title tokens > meta > file > body > fuzzy > AI', () => {
    const q = parseFilterQuery('popover icon');
    const exactPhrase = makePull({ id: 'a', title: 'Popover icon fix', bodyExcerpt: '', filePaths: [] });
    const splitTitle = makePull({ id: 'b', title: 'fix: adjust icon alignment inside popover menu', bodyExcerpt: '', filePaths: [] });
    const metaOnly = makePull({ id: 'c', title: 'fix: menu styling', headRefName: 'popover-icon-tweaks', bodyExcerpt: '', filePaths: [] });
    const fileOnly = makePull({ id: 'd', title: 'fix: styling', headRefName: 'ui-tweak', filePaths: ['src/components/popover-icon.tsx'], bodyExcerpt: '' });
    const bodyOnly = makePull({ id: 'e', title: 'fix: styling', headRefName: 'ui-tweak', filePaths: [], bodyExcerpt: 'Fixes the popover icon flicker on open.' });
    const aiOnly = makePull({ id: 'f', title: 'fix: menu alignment', headRefName: 'ui-tweak', filePaths: [], bodyExcerpt: '' });

    const sExact = evaluateMatch(exactPhrase, q, { now: NOW });
    const sSplit = evaluateMatch(splitTitle, q, { now: NOW });
    const sMeta = evaluateMatch(metaOnly, q, { now: NOW });
    const sFile = evaluateMatch(fileOnly, q, { now: NOW });
    const sBody = evaluateMatch(bodyOnly, q, { now: NOW });
    const sAi = evaluateMatch(aiOnly, q, { now: NOW, semanticScore: 0.92 });

    expect(sExact.kind).toBe('exact');
    expect(sSplit.kind).toBe('title');
    expect(sMeta.kind).toBe('meta');
    expect(sFile.kind).toBe('file');
    expect(sFile.matchedFile).toBe('src/components/popover-icon.tsx');
    expect(sBody.kind).toBe('body');
    expect(sAi.kind).toBe('ai');

    expect(sExact.score).toBeGreaterThan(sSplit.score);
    expect(sSplit.score).toBeGreaterThan(sMeta.score);
    expect(sMeta.score).toBeGreaterThan(sFile.score);
    expect(sFile.score).toBeGreaterThan(sBody.score);
    expect(sBody.score).toBeGreaterThan(sAi.score);
  });

  test('exact PR number scores highest', () => {
    const target = makePull({ number: 6315, title: 'unrelated' });
    const mention = makePull({ number: 7000, title: 'follow-up to #6315' });
    const q = parseFilterQuery('6315');
    expect(evaluateLocalMatch(target, q, false, NOW).score).toBeGreaterThan(evaluateLocalMatch(mention, q, false, NOW).score);
  });

  test('supports typo-tolerant 1-edit fuzzy fallback without outranking exact hits', () => {
    const pull = makePull({ title: 'feat: conversation virtualization' });
    const typo = evaluateLocalMatch(pull, parseFilterQuery('virtulization'), false, NOW);
    const exact = evaluateLocalMatch(pull, parseFilterQuery('virtualization'), false, NOW);
    expect(typo.kind).toBe('fuzzy');
    expect(typo.score).toBeGreaterThan(0);
    expect(exact.score).toBeGreaterThan(typo.score);
  });

  test('supports OR, file:, lines:, files:, age:, negation, and keeps conventional prefixes as text', () => {
    const pull = makePull();
    expect(evaluateLocalMatch(pull, parseFilterQuery('billing OR checkout'), false, NOW).score).toBeGreaterThan(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('file:stripe-webhook.ts'), false, NOW).score).toBeGreaterThan(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('lines:<150 files:<=5 age:<2h'), false, NOW).score).toBeGreaterThan(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('lines:>500'), false, NOW).score).toBe(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('age:>24h'), false, NOW).score).toBe(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('stripe -checkout'), false, NOW).score).toBe(0);
    expect(evaluateLocalMatch(pull, parseFilterQuery('fix(cfw-frontend-api):'), false, NOW).score).toBeGreaterThan(0);
  });

  test('passesHardConstraints blocks negated/qualifier mismatches even for AI hits', () => {
    const draft = makePull({ isDraft: true });
    const q = parseFilterQuery('billing -is:draft');
    expect(q.semanticText).toBe('billing');
    expect(passesHardConstraints(draft, q, false, NOW)).toBe(false);
    expect(evaluateMatch(draft, q, { now: NOW, semanticScore: 0.99 }).score).toBe(0);
  });

  test('highlightTitleHtml marks matched tokens safely', () => {
    const escape = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = highlightTitleHtml('fix: handle <Stripe> webhook', parseFilterQuery('stripe webhook'), escape);
    expect(html).toBe('fix: handle &lt;<mark class="filter-hit">Stripe</mark>&gt; <mark class="filter-hit">webhook</mark>');
  });
});
