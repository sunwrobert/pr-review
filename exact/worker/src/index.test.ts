import { describe, expect, test } from 'bun:test';
import { handleFetch, type Env, type R2BucketLike, type R2ObjectLike } from './index';

function fakeBucket(files: Record<string, { bytes: Uint8Array; etag?: string }>): R2BucketLike {
  return {
    async get(key: string): Promise<R2ObjectLike | null> {
      const entry = files[key];
      if (!entry) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.bytes);
            controller.close();
          },
        }),
        size: entry.bytes.byteLength,
        etag: entry.etag ?? null,
      };
    },
  };
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APK: fakeBucket({
      'hello.apk': { bytes: new Uint8Array([1, 2, 3, 4]), etag: '"hello-etag"' },
      'pr-review.apk': { bytes: new Uint8Array([5, 6, 7]), etag: '"pr-etag"' },
      'pr-review-mobile.apk': { bytes: new Uint8Array([8, 9, 10, 11, 12]), etag: '"mobile-etag"' },
    }),
    GITHUB_CLIENT_ID: 'Iv1.testclientid',
    GITHUB_CLIENT_SECRET: 'test-client-secret',
    ...overrides,
  };
}

const VALID_VERIFIER = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4';

describe('APK routes (exact parity with live exact-hello-apk)', () => {
  test('GET / and /hello.apk serve hello.apk with exact headers', async () => {
    const env = makeEnv();
    for (const path of ['/', '/hello.apk']) {
      const res = await handleFetch(new Request(`https://exact-hello-apk.sunwrobert.workers.dev${path}`), env);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
      expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="hello.apk"');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Content-Length')).toBe('4');
      expect(res.headers.get('ETag')).toBe('"hello-etag"');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
    }
  });

  test('GET /pr-review.apk and /pr-review-mobile.apk serve their respective R2 keys', async () => {
    const env = makeEnv();
    const r1 = await handleFetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review.apk'), env);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('Content-Disposition')).toBe('attachment; filename="pr-review.apk"');
    expect(new Uint8Array(await r1.arrayBuffer())).toEqual(new Uint8Array([5, 6, 7]));

    const r2 = await handleFetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review-mobile.apk'), env);
    expect(r2.status).toBe(200);
    expect(r2.headers.get('Content-Disposition')).toBe('attachment; filename="pr-review-mobile.apk"');
    expect(r2.headers.get('Content-Length')).toBe('5');
    expect(new Uint8Array(await r2.arrayBuffer())).toEqual(new Uint8Array([8, 9, 10, 11, 12]));
  });

  test('HEAD returns headers only with empty body', async () => {
    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review-mobile.apk', { method: 'HEAD' }),
      makeEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Length')).toBe('5');
    expect(res.headers.get('ETag')).toBe('"mobile-etag"');
    expect(await res.text()).toBe('');
  });

  test('unknown routes and missing R2 objects return 404 Not found', async () => {
    const r1 = await handleFetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/unknown.apk'), makeEnv());
    expect(r1.status).toBe(404);
    expect(await r1.text()).toBe('Not found');

    const r2 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review-mobile.apk'),
      makeEnv({ APK: fakeBucket({}) }),
    );
    expect(r2.status).toBe(404);
    expect(await r2.text()).toBe('Not found');
  });

  test('non-GET/HEAD on APK route returns 405 with Allow: GET, HEAD', async () => {
    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review.apk', { method: 'POST' }),
      makeEnv(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD');
    expect(await res.text()).toBe('Method not allowed');
  });
});

describe('GET /oauth/callback (redirect only, no exchange)', () => {
  test('validates state shape and 302s to prreview://oauth?code=...&state=... without calling GitHub', async () => {
    let fetchCalled = false;
    const mockFetch = (async () => {
      fetchCalled = true;
      return new Response('{}');
    }) as unknown as typeof fetch;

    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=gh_code_123&state=nonce_abcdef123456'),
      makeEnv(),
      mockFetch,
    );

    expect(fetchCalled).toBe(false);
    expect(res.status).toBe(302);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const loc = new URL(res.headers.get('Location')!);
    expect(`${loc.protocol}//${loc.host}`).toBe('prreview://oauth');
    expect(loc.searchParams.get('code')).toBe('gh_code_123');
    expect(loc.searchParams.get('state')).toBe('nonce_abcdef123456');
    expect(loc.searchParams.get('token')).toBeNull();
  });

  test('rejects missing or invalid state', async () => {
    const r1 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=abc'),
      makeEnv(),
    );
    expect(r1.status).toBe(302);
    expect(new URL(r1.headers.get('Location')!).searchParams.get('error')).toBe('invalid_state');

    const r2 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=abc&state=short'),
      makeEnv(),
    );
    expect(r2.status).toBe(302);
    expect(new URL(r2.headers.get('Location')!).searchParams.get('error')).toBe('invalid_state');
  });

  test('forwards GitHub OAuth error and handles missing code', async () => {
    const r1 = await handleFetch(
      new Request(
        'https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?error=access_denied&error_description=User+denied&state=nonce_abcdef123456',
      ),
      makeEnv(),
    );
    expect(r1.status).toBe(302);
    const loc1 = new URL(r1.headers.get('Location')!);
    expect(loc1.searchParams.get('error')).toBe('access_denied');
    expect(loc1.searchParams.get('error_description')).toBe('User denied');
    expect(loc1.searchParams.get('state')).toBe('nonce_abcdef123456');

    const r2 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?state=nonce_abcdef123456'),
      makeEnv(),
    );
    expect(r2.status).toBe(302);
    expect(new URL(r2.headers.get('Location')!).searchParams.get('error')).toBe('missing_code');
  });

  test('rejects non-GET on /oauth/callback with 405 Allow: GET', async () => {
    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback', { method: 'POST' }),
      makeEnv(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
  });
});

describe('POST /oauth/token (PKCE code + verifier exchange)', () => {
  test('exchanges code + code_verifier with GitHub and returns {access_token} JSON with no-store', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify({ access_token: 'gho_fake_token_xyz', token_type: 'bearer', scope: 'repo,read:org' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'gh_code_456', code_verifier: VALID_VERIFIER }),
      }),
      makeEnv(),
      mockFetch,
    );

    expect(seenUrl).toBe('https://github.com/login/oauth/access_token');
    expect(seenInit?.method).toBe('POST');
    expect(JSON.parse(String(seenInit?.body))).toEqual({
      client_id: 'Iv1.testclientid',
      client_secret: 'test-client-secret',
      code: 'gh_code_456',
      code_verifier: VALID_VERIFIER,
      redirect_uri: 'https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback',
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(await res.json()).toEqual({ access_token: 'gho_fake_token_xyz' });
  });

  test('rejects non-POST on /oauth/token with 405 Allow: POST', async () => {
    const res = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', { method: 'GET' }),
      makeEnv(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });

  test('returns 400 JSON when code_verifier or code is missing or invalid', async () => {
    const r1 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'gh_code_456' }),
      }),
      makeEnv(),
    );
    expect(r1.status).toBe(400);
    expect(r1.headers.get('Cache-Control')).toBe('no-store');
    expect((await r1.json() as { error: string }).error).toBe('missing_code_verifier');

    const r2 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'gh_code_456', code_verifier: 'too_short' }),
      }),
      makeEnv(),
    );
    expect(r2.status).toBe(400);
    expect((await r2.json() as { error: string }).error).toBe('missing_code_verifier');

    const r3 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code_verifier: VALID_VERIFIER }),
      }),
      makeEnv(),
    );
    expect(r3.status).toBe(400);
    expect((await r3.json() as { error: string }).error).toBe('missing_code');
  });

  test('passes through GitHub OAuth error payload as 400 JSON and handles missing credentials', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const r1 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'expired', code_verifier: VALID_VERIFIER }),
      }),
      makeEnv(),
      mockFetch,
    );
    expect(r1.status).toBe(400);
    expect(r1.headers.get('Cache-Control')).toBe('no-store');
    expect(await r1.json()).toEqual({
      error: 'bad_verification_code',
      error_description: 'The code passed is incorrect or expired.',
    });

    const r2 = await handleFetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'gh_code', code_verifier: VALID_VERIFIER }),
      }),
      makeEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    expect(r2.status).toBe(500);
    expect((await r2.json() as { error: string }).error).toBe('server_misconfigured');
  });
});
