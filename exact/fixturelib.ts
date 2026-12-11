// Shared benchmark & UI fixtures: deterministic, fictional data only.
//
// generatePulls / generateDiff / FIXTURE_NOW preserve the deterministic seed
// and shape of bench/fixtures.ts in the repository root, extended with
// fictional authors, checks, reviewers, inbox buckets ("review_requests" and
// "my_open_prs"), a 2k+ line diff fixture (LARGE_2K_PR_NUMBER), and the
// huge-diff fixture (HUGE_PR_NUMBER).

export interface FixtureCheck {
  name: string;
  status: 'COMPLETED' | 'IN_PROGRESS' | 'QUEUED';
  conclusion: 'SUCCESS' | 'FAILURE' | 'NEUTRAL' | 'SKIPPED' | '';
  detail: string;
}

export interface FixtureReviewer {
  login: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'PENDING';
}

export interface FixturePull {
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  baseRefName: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  mergeQueueEntry: { position: number; state: string } | null;
  author: { login: string; avatarUrl: string };
  repository: { nameWithOwner: string };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  bucket: 'review_requests' | 'my_open_prs';
  checks: FixtureCheck[];
  reviewers: FixtureReviewer[];
}

export const FIXTURE_NOW = Date.parse('2026-09-26T12:00:00Z');

function mulberry32(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const WORDS = ['refactor', 'feat', 'fix', 'perf', 'test', 'chore', 'share', 'router', 'filter', 'accordion', 'cache', 'billing', 'models', 'sidebar', 'trust-score', 'merge', 'queue', 'i18n', 'dialog', 'icons'];

const FICTIONAL_AUTHORS = [
  'mira-chen',
  'devon-park',
  'tomas-silva',
  'nadia-okafor',
  'samir-patel',
  'kieran-cole',
  'hana-sato',
  'elena-voss',
];

const CURATED_TITLES: Record<number, { title: string; repo: string; branch: string; author: string; check: string; review: FixturePull['reviewDecision']; additions: number; deletions: number; files: number; bucket?: 'review_requests' | 'my_open_prs' }> = {
  0: {
    title: 'feat(router): preserve scroll position when returning from diff view',
    repo: 'acme/web',
    branch: 'mira/preserve-scroll',
    author: 'mira-chen',
    check: 'SUCCESS',
    review: 'REVIEW_REQUIRED',
    additions: 148,
    deletions: 34,
    files: 4,
  },
  1: {
    title: 'fix(cache): evict stale review drafts after head sha changes',
    repo: 'acme/api',
    branch: 'devon/evict-stale-drafts',
    author: 'devon-park',
    check: 'FAILURE',
    review: 'CHANGES_REQUESTED',
    additions: 86,
    deletions: 41,
    files: 3,
  },
  2: {
    title: 'perf(diff): virtualize 2k+ line hunk chunks with fixed row heights',
    repo: 'acme/web',
    branch: 'tomas/diff-chunking-2k',
    author: 'tomas-silva',
    check: 'SUCCESS',
    review: 'REVIEW_REQUIRED',
    additions: 1580,
    deletions: 620,
    files: 5,
  },
  3: {
    title: 'feat(queue): add bulk confirm sheet for merge and approve actions',
    repo: 'acme/web',
    branch: 'nadia/bulk-confirm',
    author: 'nadia-okafor',
    check: 'PENDING',
    review: 'REVIEW_REQUIRED',
    additions: 214,
    deletions: 19,
    files: 6,
  },
  4: {
    title: 'refactor(billing): split webhook retry policy into pure state machine',
    repo: 'acme/api',
    branch: 'samir/webhook-retry-fsm',
    author: 'samir-patel',
    check: 'SUCCESS',
    review: 'APPROVED',
    additions: 312,
    deletions: 188,
    files: 7,
  },
  5: {
    title: 'fix(auth): validate OAuth PKCE state before persisting session token',
    repo: 'acme/mobile',
    branch: 'you/oauth-pkce-state',
    author: 'alex-rivera',
    check: 'SUCCESS',
    review: 'APPROVED',
    additions: 194,
    deletions: 62,
    files: 4,
    bucket: 'my_open_prs',
  },
  6: {
    title: 'feat(diff): tap gutter line to anchor inline review comment sheet',
    repo: 'acme/mobile',
    branch: 'you/inline-comment-sheet',
    author: 'alex-rivera',
    check: 'PENDING',
    review: 'REVIEW_REQUIRED',
    additions: 276,
    deletions: 48,
    files: 5,
    bucket: 'my_open_prs',
  },
  7: {
    title: 'chore(ci): cache Android Gradle wrapper and NDK targets across runs',
    repo: 'acme/mobile',
    branch: 'you/ci-gradle-cache',
    author: 'alex-rivera',
    check: 'FAILURE',
    review: 'CHANGES_REQUESTED',
    additions: 45,
    deletions: 12,
    files: 2,
    bucket: 'my_open_prs',
  },
};

function checksForState(state: string): FixtureCheck[] {
  if (state === 'FAILURE') {
    return [
      { name: 'typecheck', status: 'COMPLETED', conclusion: 'SUCCESS', detail: '0 errors · 14s' },
      { name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE', detail: '2 failed in cache.test.ts · 42s' },
      { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detail: 'clean · 8s' },
      { name: 'android-build', status: 'COMPLETED', conclusion: 'SUCCESS', detail: 'APK 14.2 MB · 1m 18s' },
    ];
  }
  if (state === 'PENDING') {
    return [
      { name: 'typecheck', status: 'COMPLETED', conclusion: 'SUCCESS', detail: '0 errors · 12s' },
      { name: 'unit-tests', status: 'IN_PROGRESS', conclusion: '', detail: 'running shard 2/4…' },
      { name: 'e2e-mobile', status: 'QUEUED', conclusion: '', detail: 'waiting for runner' },
    ];
  }
  return [
    { name: 'typecheck', status: 'COMPLETED', conclusion: 'SUCCESS', detail: '0 errors · 11s' },
    { name: 'unit-tests', status: 'COMPLETED', conclusion: 'SUCCESS', detail: '148 passed · 36s' },
    { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detail: 'clean · 7s' },
    { name: 'android-build', status: 'COMPLETED', conclusion: 'SUCCESS', detail: 'APK 14.2 MB · 1m 04s' },
  ];
}

function reviewersForDecision(decision: FixturePull['reviewDecision'], author: string): FixtureReviewer[] {
  const pool = FICTIONAL_AUTHORS.filter((name) => name !== author);
  const r0 = pool[0] ?? 'mira-chen';
  const r1 = pool[1] ?? 'devon-park';
  const r2 = pool[2] ?? 'hana-sato';
  if (decision === 'APPROVED') {
    return [
      { login: r0, state: 'APPROVED' },
      { login: r1, state: 'COMMENTED' },
    ];
  }
  if (decision === 'CHANGES_REQUESTED') {
    return [
      { login: r0, state: 'CHANGES_REQUESTED' },
      { login: r1, state: 'PENDING' },
    ];
  }
  return [
    { login: r0, state: 'PENDING' },
    { login: r1, state: 'COMMENTED' },
    { login: r2, state: 'PENDING' },
  ];
}

export function generatePulls(count: number, seed = 42): FixturePull[] {
  const random = mulberry32(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  return Array.from({ length: count }, (_, index) => {
    const number = 40_000 + index;
    const repo = pick(['o/web', 'o/web', 'o/web', 'o/api', 'o/plugins']);
    const generatedTitle = `${pick(WORDS)}(${pick(WORDS)}): ${Array.from({ length: 4 + Math.floor(random() * 6) }, () => pick(WORDS)).join(' ')}`;
    const isDraft = random() < 0.05;
    const createdAt = new Date(FIXTURE_NOW - Math.floor(random() * 30 * 86_400_000)).toISOString();
    const updatedAt = new Date(FIXTURE_NOW - Math.floor(random() * 5 * 86_400_000)).toISOString();
    const additions = Math.floor(random() ** 3 * 3_000);
    const deletions = Math.floor(random() ** 3 * 800);
    const changedFiles = 1 + Math.floor(random() * 30);
    const reviewDecision = pick(['APPROVED', 'APPROVED', 'REVIEW_REQUIRED', 'CHANGES_REQUESTED', null] as const);
    const mergeQueueEntry = random() < 0.08 ? { position: Math.floor(random() * 6), state: 'QUEUED' } : null;
    const checkState = pick(['SUCCESS', 'SUCCESS', 'SUCCESS', 'FAILURE', 'PENDING']);

    const curated = CURATED_TITLES[index];
    const bucket: 'review_requests' | 'my_open_prs' = curated?.bucket ?? (index % 10 === 9 ? 'my_open_prs' : 'review_requests');
    const authorLogin = curated?.author ?? (bucket === 'my_open_prs' ? 'alex-rivera' : FICTIONAL_AUTHORS[index % FICTIONAL_AUTHORS.length]!);
    const finalReview = curated ? curated.review : reviewDecision;
    const finalCheck = curated ? curated.check : checkState;

    return {
      id: `PR_${seed}_${index}`,
      number,
      title: curated?.title ?? generatedTitle,
      url: `https://github.com/${curated?.repo ?? repo}/pull/${number}`,
      isDraft: curated ? false : isDraft,
      createdAt,
      updatedAt,
      additions: curated?.additions ?? additions,
      deletions: curated?.deletions ?? deletions,
      changedFiles: curated?.files ?? changedFiles,
      headRefName: curated?.branch ?? `branch-${number}`,
      baseRefName: 'main',
      reviewDecision: finalReview,
      mergeQueueEntry,
      author: { login: authorLogin, avatarUrl: '' },
      repository: { nameWithOwner: curated?.repo ?? repo },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: finalCheck } } }] },
      bucket,
      checks: checksForState(finalCheck),
      reviewers: reviewersForDecision(finalReview, authorLogin),
    };
  });
}

// 2k+ line diff fixture for mobile scroll FPS / jank benchmarks.
export const LARGE_2K_PR_NUMBER = 40_002;
// Huge-diff fixture (140 small files, 6 large files, 8k lockfile, 3k snapshot).
export const HUGE_PR_NUMBER = 40_010;

export function generateDiff(pull: FixturePull, seed = 7): string {
  const random = mulberry32(seed + pull.number);
  const files = Math.max(1, Math.min(pull.changedFiles, 24));
  return Array.from({ length: files }, (_, fileIndex) => {
    const path = fileIndex === 0
      ? `src/router/scroll-restore.ts`
      : fileIndex === 1
        ? `src/state/review-draft.ts`
        : `src/module-${fileIndex}/file-${pull.number}-${fileIndex}.ts`;
    const lines = 18 + Math.floor(random() * 90);
    const body = Array.from({ length: lines }, (_, line) => {
      const roll = random();
      const code = `  const value${line} = compute(${line}, '${WORDS[line % WORDS.length]}');`;
      return roll < 0.2 ? `+${code}` : roll < 0.3 ? `-${code}` : ` ${code}`;
    });
    const added = body.filter((line) => line.startsWith('+')).length;
    const removed = body.filter((line) => line.startsWith('-')).length;
    const context = body.length - added - removed;
    return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,${context + removed} +1,${context + added} @@\n${body.join('\n')}\n`;
  }).join('');
}

export function generateBodyMarkdown(pull: FixturePull): string {
  return [
    `## Summary\n\n${pull.title}. Keeps the mobile review loop responsive with virtualized chunk rows and one-thumb review submission.`,
    `## Changes\n\n- Updates \`${pull.headRefName}\` against \`${pull.baseRefName}\` (${pull.changedFiles} files, +${pull.additions} / -${pull.deletions})\n- Preserves scroll offset and collapsed file states across navigation\n- Adds regression coverage for inline review comments and bulk confirm`,
    `## Verification\n\n\`\`\`\nbun run test\nbun exact.mjs verify\n\`\`\``,
  ].join('\n\n');
}

function hugeFileLines(random: () => number, count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, line) => {
    const roll = random();
    const code = `  const ${prefix}${line} = compute(${line}, '${WORDS[line % WORDS.length]}');`;
    return roll < 0.45 ? `+${code}` : roll < 0.55 ? `-${code}` : ` ${code}`;
  });
}

function patchFile(path: string, body: string[], renameFrom?: string): string {
  const added = body.filter((line) => line.startsWith('+')).length;
  const removed = body.filter((line) => line.startsWith('-')).length;
  const context = body.length - added - removed;
  const rename = renameFrom == null ? '' : `rename from ${renameFrom}\nrename to ${path}\n`;
  return `diff --git a/${renameFrom ?? path} b/${path}\n${rename}--- a/${renameFrom ?? path}\n+++ b/${path}\n@@ -1,${context + removed} +1,${context + added} @@\n${body.join('\n')}\n`;
}

/** 2,400+ line diff fixture across 5 files (two expanded ~1,100-line files + small files + collapsed large file). */
export function large2kPatch(seed = 23): string {
  const random = mulberry32(seed);
  const parts: string[] = [];
  // Two medium-large files under the 1,500-line auto-collapse threshold so
  // scrolling immediately exercises 2,200+ rendered lines without even expanding.
  parts.push(patchFile('src/diff/virtual-scroller.ts', hugeFileLines(random, 1_150, 'scroller_')));
  parts.push(patchFile('src/diff/hunk-chunker.ts', hugeFileLines(random, 1_100, 'chunker_')));
  parts.push(patchFile('src/diff/line-gutter.ts', hugeFileLines(random, 140, 'gutter_')));
  parts.push(patchFile('src/diff/inline-anchor.ts', hugeFileLines(random, 90, 'anchor_')));
  // Plus one >1,500-line file that starts collapsed by default to test expand-on-tap.
  parts.push(patchFile('src/diff/generated-grammar.ts', hugeFileLines(random, 1_850, 'grammar_')));
  return parts.join('');
}

export function hugePatch(seed = 11): string {
  const random = mulberry32(seed);
  const parts: string[] = [];
  for (let index = 0; index < 140; index += 1) {
    const lines = 20 + Math.floor(random() * 120);
    parts.push(patchFile(`src/huge/module-${index % 12}/part-${index}.ts`, hugeFileLines(random, lines, `small${index}_`)));
  }
  for (let index = 0; index < 6; index += 1) {
    const lines = 1_800 + Math.floor(random() * 3_700);
    parts.push(patchFile(`src/huge/core/big-${index}.ts`, hugeFileLines(random, lines, `big${index}_`)));
  }
  parts.push(patchFile('bun.lock', hugeFileLines(random, 8_000, 'lock')));
  parts.push(patchFile('src/huge/__snapshots__/big.snap', hugeFileLines(random, 3_000, 'snap')));
  parts.push(patchFile('src/huge/renamed-new.ts', hugeFileLines(random, 90, 'ren'), 'src/huge/renamed-old.ts'));
  return parts.join('');
}

/** The patch one fixture pull carries: hugePatch for HUGE_PR_NUMBER, large2kPatch for LARGE_2K_PR_NUMBER, or generateDiff. */
export function fixtureDiff(pull: FixturePull): string {
  if (pull.number === HUGE_PR_NUMBER) return hugePatch();
  if (pull.number === LARGE_2K_PR_NUMBER) return large2kPatch();
  return generateDiff(pull);
}
