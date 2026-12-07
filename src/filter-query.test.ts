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
  test('searching "Ori" prioritizes ori repo + Ori PRs and excludes historical/priority/stories false positives', () => {
    const q = parseFilterQuery('Ori');
    const oriRepoPr = makePull({
      id: 'ori-repo',
      number: 6315,
      repository: { nameWithOwner: 'OpenRouterIncubator/ori' },
      title: 'fix(desktop): keep menu icons steady on open',
      headRefName: 'devin/menu-icons',
      bodyExcerpt: '',
      filePaths: [],
    });
    const oriScopePr = makePull({
      id: 'ori-scope',
      number: 71723,
      title: 'fix(ori): retain unapplied MCP access edits',
      headRefName: 'devin/mcp-edits',
      bodyExcerpt: '',
      filePaths: [],
    });
    const oriTitlePr = makePull({
      id: 'ori-title',
      number: 72525,
      title: 'fix(web): retry Ori setup permission reads',
      headRefName: 'devin/setup-perms',
      bodyExcerpt: '',
      filePaths: [],
    });
    const historicalFalse = makePull({
      id: 'false-historical',
      number: 886,
      repository: { nameWithOwner: 'OpenRouterTeam/agent-plugins' },
      title: 'fix(bean): recognize historical kickoff punctuation',
      headRefName: 'devin/historical-kickoff',
      bodyExcerpt: 'Preserves original authorization priority in stories.',
      filePaths: ['components/Button.stories.tsx'],
    });

    const sRepo = evaluateLocalMatch(oriRepoPr, q, false, NOW);
    const sScope = evaluateLocalMatch(oriScopePr, q, false, NOW);
    const sTitle = evaluateLocalMatch(oriTitlePr, q, false, NOW);
    const sFalse = evaluateLocalMatch(historicalFalse, q, false, NOW);

    expect(sRepo.score).toBeGreaterThan(sScope.score);
    expect(sScope.score).toBeGreaterThan(sTitle.score);
    expect(sTitle.score).toBeGreaterThan(0);
    expect(sFalse.score).toBe(0);
  });

  test('ranks exact repo/phrase > title tokens > meta > file > body > fuzzy > AI', () => {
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

  test('supports typo-tolerant 1-edit fuzzy fallback without false-matching short words', () => {
    const pull = makePull({ title: 'feat: conversation virtualization' });
    const typo = evaluateLocalMatch(pull, parseFilterQuery('virtulization'), false, NOW);
    const exact = evaluateLocalMatch(pull, parseFilterQuery('virtualization'), false, NOW);
    expect(typo.kind).toBe('fuzzy');
    expect(typo.score).toBeGreaterThan(0);
    expect(exact.score).toBeGreaterThan(typo.score);
    // Short words should not fuzzy-match unrelated words
    expect(evaluateLocalMatch(makePull({ title: 'fix: org settings' }), parseFilterQuery('ori'), false, NOW).score).toBe(0);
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

  test('searching "test" or boilerplate tokens ignores .test.tsx / .spec.ts suffixes, src/index paths, and template body noise while file: and literals still work', () => {
    const featureWithTestFile = makePull({
      id: 'feat',
      title: 'fix(desktop): show a streaming reply only once',
      headRefName: 'sunwrobert/keep-streamed-reply-single',
      filePaths: ['apps/desktop/src/renderer/chat/transcript.tsx', 'apps/desktop/src/renderer/chat/transcript.test.tsx'],
      bodyExcerpt: '## Summary\nFixes duplicate streaming replies.\n## Test plan\nRan bun test across transcript tests.',
    });
    const actualTestPr = makePull({
      id: 'real-test',
      title: 'test(ori-store): add Linux LD_PRELOAD fault-injection tests',
      headRefName: 'sunwrobert/ori-store-fault-tests',
      filePaths: ['crates/ori-store/src/lib.rs'],
    });

    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('test')).score).toBe(0);
    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('tsx')).score).toBe(0);
    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('src')).score).toBe(0);
    expect(evaluateLocalMatch(actualTestPr, parseFilterQuery('test')).score).toBeGreaterThan(700);
    // Domain name inside a `.test.tsx` file path still matches!
    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('transcript')).kind).toBe('file');
    // Explicit `file:` qualifier or punctuated literal still matches `.test.tsx`
    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('file:.test.tsx')).score).toBeGreaterThan(0);
    expect(evaluateLocalMatch(featureWithTestFile, parseFilterQuery('.test.tsx')).kind).toBe('file');
    // `-test` excludes test PRs without hiding feature PRs that added unit tests
    expect(passesHardConstraints(featureWithTestFile, parseFilterQuery('-test'))).toBe(true);
    expect(passesHardConstraints(actualTestPr, parseFilterQuery('-test'))).toBe(false);
  });

  test('highlightTitleHtml marks matched tokens safely without highlighting mid-word short tokens', () => {
    const escape = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    expect(highlightTitleHtml('fix: handle <Stripe> webhook', parseFilterQuery('stripe webhook'), escape)).toBe(
      'fix: handle &lt;<mark class="filter-hit">Stripe</mark>&gt; <mark class="filter-hit">webhook</mark>',
    );
    expect(highlightTitleHtml('fix(ori): historical priority', parseFilterQuery('ori'), escape)).toBe(
      'fix(<mark class="filter-hit">ori</mark>): historical priority',
    );
  });
});
