import { describe, expect, test } from 'bun:test';
import {
  APP_CALLBACK,
  AUTHORED_QUERY,
  DEQUEUE_MUTATION,
  OAUTH_AUTHORIZE,
  OAUTH_CALLBACK,
  OAUTH_SCOPE,
  OAUTH_TOKEN_URL,
  REVIEW_QUERY,
  GitHubError,
  authorizeUrl,
  closePull,
  dequeuePull,
  exchangeOAuthCode,
  filesToPatch,
  idFromUrl,
  inbox,
  liveId,
  mergePull,
  newOAuthState,
  parseLiveId,
  pkceChallenge,
  pullDetail,
  pullFiles,
  pullPatch,
  readCallback,
  submitReview,
  type Http,
} from './github.ts';

interface Recorded { url: string; method: string; headers: Record<string, string>; body: unknown }

function mockHttp(responder: (req: Recorded) => Response | Promise<Response>): { http: Http; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const http: Http = async (url, init) => {
    const rec: Recorded = {
      url,
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(rec);
    return responder(rec);
  };
  return { http, calls };
}

describe('GitHub live API request shapes (mocked HTTP)', () => {
  test('inbox queries authored open PRs and review requests via GraphQL across repos', async () => {
    const { http, calls } = mockHttp(() =>
      new Response(JSON.stringify({
        data: {
          viewer: { login: 'octo-dev' },
          review: { nodes: [{ id: 'PR_1', number: 12, title: 'Fix cache', url: 'https://github.com/org/api/pull/12', isDraft: false, updatedAt: '2026-10-01T00:00:00Z', additions: 10, deletions: 2, changedFiles: 1, headRefName: 'fix', baseRefName: 'main', reviewDecision: 'REVIEW_REQUIRED', mergeQueueEntry: null, author: { login: 'mira' }, repository: { nameWithOwner: 'org/api' }, commits: { nodes: [] } }] },
          authored: { nodes: [{ id: 'PR_2', number: 34, title: 'Add mobile', url: 'https://github.com/org/web/pull/34', isDraft: false, updatedAt: '2026-10-01T00:00:00Z', additions: 90, deletions: 10, changedFiles: 4, headRefName: 'mobile', baseRefName: 'main', reviewDecision: 'APPROVED', mergeQueueEntry: null, author: { login: 'octo-dev' }, repository: { nameWithOwner: 'org/web' }, commits: { nodes: [] } }] },
        },
      }), { status: 200 }),
    );

    const res = await inbox(http, 'gho_test_token');
    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe('https://api.github.com/graphql');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers.authorization).toBe('Bearer gho_test_token');
    const body = calls[0]!.body as { query: string; variables: { review: string; authored: string } };
    expect(body.variables.review).toBe(REVIEW_QUERY);
    expect(body.variables.authored).toBe(AUTHORED_QUERY);
    expect(res.viewer).toBe('octo-dev');
    expect(res.review.map((p) => p.repository.nameWithOwner)).toEqual(['org/api']);
    expect(res.authored.map((p) => p.repository.nameWithOwner)).toEqual(['org/web']);
  });

  test('pullDetail and pullFiles work unauthenticated for public repos (no Authorization header)', async () => {
    const { http, calls } = mockHttp((req) => {
      if (req.url.endsWith('/pulls/7')) {
        return new Response(JSON.stringify({
          node_id: 'PR_kwDO7', number: 7, title: 'Public PR', html_url: 'https://github.com/acme/pub/pull/7',
          body: 'Hello', state: 'closed', draft: false, merged: true, user: { login: 'mira' },
          head: { ref: 'feat', sha: 'abc123', label: 'acme:feat' }, base: { ref: 'main' },
          additions: 5, deletions: 1, changed_files: 1, requested_reviewers: [{ login: 'devon' }],
        }), { status: 200 });
      }
      if (req.url.includes('/check-runs')) {
        return new Response(JSON.stringify({ check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success', output: { title: 'ok' } }] }), { status: 200 });
      }
      if (req.url.includes('/status')) {
        return new Response(JSON.stringify({ statuses: [] }), { status: 200 });
      }
      if (req.url.includes('/reviews')) {
        return new Response(JSON.stringify([{ user: { login: 'tomas' }, state: 'APPROVED' }]), { status: 200 });
      }
      if (req.url.includes('/files')) {
        return new Response(JSON.stringify([{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;' }]), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const detail = await pullDetail(http, '', 'acme/pub', 7);
    const files = await pullFiles(http, '', 'acme/pub', 7);
    expect(calls.every((c) => !('authorization' in c.headers))).toBe(true);
    expect(detail.checks).toEqual([{ name: 'ci', state: 'success', detail: 'ok' }]);
    expect(detail.reviewers).toEqual([{ login: 'tomas', state: 'APPROVED' }, { login: 'devon', state: 'PENDING' }]);
    expect(filesToPatch(files)).toContain('diff --git a/src/a.ts b/src/a.ts');
  });

  test('submitReview POSTs exact APPROVE / REQUEST_CHANGES / COMMENT payload with pending inline comments', async () => {
    const { http, calls } = mockHttp(() => new Response(JSON.stringify({ html_url: 'https://github.com/acme/web/pull/9#pullrequestreview-1', state: 'CHANGES_REQUESTED' }), { status: 200 }));

    await submitReview(http, 'gho_secret', 'acme/web', 9, 'sha_head_9', 'REQUEST_CHANGES', 'Two nits', [
      { path: 'src/router.ts', line: 42, side: 'RIGHT', body: 'Guard empty stack' },
      { path: 'src/cache.ts', line: 17, side: 'LEFT', body: 'Why remove this check?' },
    ]);

    expect(calls.length).toBe(1);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/web/pulls/9/reviews');
    expect(calls[0]!.headers.authorization).toBe('Bearer gho_secret');
    expect(calls[0]!.body).toEqual({
      commit_id: 'sha_head_9',
      event: 'REQUEST_CHANGES',
      body: 'Two nits',
      comments: [
        { path: 'src/router.ts', line: 42, side: 'RIGHT', body: 'Guard empty stack' },
        { path: 'src/cache.ts', line: 17, side: 'LEFT', body: 'Why remove this check?' },
      ],
    });

    await submitReview(http, 'gho_secret', 'acme/web', 9, '', 'APPROVE', '', []);
    expect(calls[1]!.body).toEqual({ event: 'APPROVE' });

    await submitReview(http, 'gho_secret', 'acme/web', 9, 'sha_head_9', 'COMMENT', 'Looks clean', []);
    expect(calls[2]!.body).toEqual({ commit_id: 'sha_head_9', event: 'COMMENT', body: 'Looks clean' });
  });

  test('mergePull, closePull, and dequeuePull send exact REST/GraphQL shapes', async () => {
    const { http, calls } = mockHttp((req) => {
      if (req.method === 'GET' && req.url.endsWith('/pulls/15')) {
        return new Response(JSON.stringify({ node_id: 'PR_node_15' }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { dequeuePullRequest: { clientMutationId: null } } }), { status: 200 });
    });

    await mergePull(http, 'tok', 'acme/web', 15);
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/web/pulls/15/merge');
    expect(calls[0]!.body).toEqual({ merge_method: 'squash' });

    await closePull(http, 'tok', 'acme/web', 15);
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.url).toBe('https://api.github.com/repos/acme/web/pulls/15');
    expect(calls[1]!.body).toEqual({ state: 'closed' });

    await dequeuePull(http, 'tok', 'acme/web', 15);
    expect(calls[3]!.method).toBe('POST');
    expect(calls[3]!.url).toBe('https://api.github.com/graphql');
    expect(calls[3]!.body).toEqual({ query: DEQUEUE_MUTATION, variables: { id: 'PR_node_15' } });
  });

  test('liveId, parseLiveId, and idFromUrl parse GitHub PR URLs and shorthands', () => {
    expect(parseLiveId(liveId('sunwrobert/pr-review', 12))).toEqual({ repo: 'sunwrobert/pr-review', number: 12 });
    expect(idFromUrl('https://github.com/expo/exact/pull/42')).toBe('gh~expo~exact~42');
    expect(idFromUrl('sunwrobert/pr-review#5')).toBe('gh~sunwrobert~pr-review~5');
    expect(idFromUrl('not a pr')).toBeNull();
  });
});

describe('OAuth PKCE & callback state validation', () => {
  test('builds GitHub authorize URL with pure-nonce state (never carrying verifier) and S256 PKCE challenge', async () => {
    const fixedRandom = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);
    const { state, verifier } = newOAuthState(fixedRandom);
    expect(state).not.toContain(verifier);
    expect(state.length).toBeGreaterThanOrEqual(16);

    const url = new URL(await authorizeUrl('Ov23liPLACEHOLDER', state, verifier));
    expect(`${url.origin}${url.pathname}`).toBe(OAUTH_AUTHORIZE);
    expect(url.searchParams.get('client_id')).toBe('Ov23liPLACEHOLDER');
    expect(url.searchParams.get('redirect_uri')).toBe(OAUTH_CALLBACK);
    expect(url.searchParams.get('scope')).toBe(OAUTH_SCOPE);
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(await pkceChallenge(verifier));
  });

  test('readCallback validates state and extracts code or error; exchangeOAuthCode POSTs {code, code_verifier}', async () => {
    expect(readCallback(`${APP_CALLBACK}?code=gh_code_999&state=nonce_123456`, 'nonce_123456')).toEqual({ code: 'gh_code_999' });
    expect(readCallback(`${APP_CALLBACK}/?code=gh_code_999&state=nonce_123456`, 'nonce_123456')).toEqual({ code: 'gh_code_999' });
    expect(readCallback(`${APP_CALLBACK}?code=gh_code_999&state=wrong`, 'nonce_123456')).toEqual({ error: 'Sign-in state did not match; try again' });
    expect(readCallback(`${APP_CALLBACK}?error=access_denied&error_description=Cancelled&state=nonce_123456`, 'nonce_123456')).toEqual({ error: 'access_denied: Cancelled' });

    const { calls, http } = mockHttp(() => new Response(JSON.stringify({ access_token: 'gho_exchanged_token' }), { status: 200 }));
    const res = await exchangeOAuthCode(http, 'gh_code_999', 'verifier_secret_value_0123456789abcdef0123456789');
    expect(res).toEqual({ token: 'gho_exchanged_token' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe(OAUTH_TOKEN_URL);
    expect(calls[0]!.body).toEqual({ code: 'gh_code_999', code_verifier: 'verifier_secret_value_0123456789abcdef0123456789' });
  });
});

describe('Rate-limit error message and public PR .patch fallback', () => {
  const SAMPLE_PATCH = [
    'From 8ab6b1b83229d06fc57e533bdcf605938f22df7b Mon Sep 17 00:00:00 2001',
    'From: 0xmosta <iamostadev@icloud.com>',
    'Date: Thu, 10 Dec 2026 17:06:50 +0100',
    'Subject: [PATCH] Android: generic monospace is Droid Sans Mono',
    '',
    'Use Droid Sans Mono on Android.',
    '---',
    'diff --git a/src/catalog.rs b/src/catalog.rs',
    '--- a/src/catalog.rs',
    '+++ b/src/catalog.rs',
    '@@ -1,2 +1,3 @@',
    ' fn family() {',
    '-  "Cutive Mono"',
    '+  "Droid Sans Mono"',
    '+  // fallback',
    ' }',
    '',
  ].join('\n');

  test('falls back to github.com .patch when unauthenticated API hits 403 rate limit', async () => {
    const http: Http = async (url) => {
      if (url.startsWith('https://api.github.com/')) {
        return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0' },
        });
      }
      if (url === 'https://patch-diff.githubusercontent.com/raw/expo/exact/pull/4103.patch') {
        return new Response(SAMPLE_PATCH, { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`unexpected url ${url}`);
    };

    const d = await pullDetail(http, '', 'expo/exact', 4103);
    expect(d.pull.title).toBe('Android: generic monospace is Droid Sans Mono');
    expect(d.pull.user.login).toBe('0xmosta');
    expect(d.pull.additions).toBe(2);
    expect(d.pull.deletions).toBe(1);
    expect(d.pull.changed_files).toBe(1);

    const patch = await pullPatch(http, '', 'expo/exact', 4103);
    expect(patch).toContain('diff --git a/src/catalog.rs b/src/catalog.rs');
  });

  test('surfaces friendly rate-limit error message when authenticated API is rate-limited', async () => {
    const http: Http = async () =>
      new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0' },
      });

    let err: unknown;
    try {
      await pullDetail(http, 'gho_token', 'expo/exact', 4103);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(GitHubError);
    expect((err as Error).message).toBe('GitHub rate limit hit, sign in to continue');
  });
});
