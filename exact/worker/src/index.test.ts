import { describe, expect, test } from 'bun:test';
import worker, { createHandler, type Env, type R2ObjectLike } from './index.ts';

function fakeBucket(files: Record<string, { data: Uint8Array; etag?: string }>): Env['APK'] {
  return {
    async get(key: string): Promise<R2ObjectLike | null> {
      const item = files[key];
      if (!item) return null;
      return {
        size: item.data.byteLength,
        etag: item.etag ?? 'etag-123',
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(item.data);
            controller.close();
          },
        }),
      };
    },
  };
}

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    APK: fakeBucket({
      'hello.apk': { data: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), etag: '"hello-etag"' },
      'pr-review.apk': { data: new Uint8Array([1, 2, 3, 4, 5]), etag: '"pr-etag"' },
      'pr-review-mobile.apk': { data: new Uint8Array([9, 8, 7]), etag: '"mobile-etag"' },
    }),
    GITHUB_CLIENT_ID: 'Iv1.testclientid',
    GITHUB_CLIENT_SECRET: 'test-client-secret-value',
    ...overrides,
  };
}

describe('APK serving', () => {
  test('GET / and /hello.apk serve hello.apk with exact headers', async () => {
    for (const path of ['/', '/hello.apk']) {
      const res = await worker.fetch(new Request(`https://exact-hello-apk.sunwrobert.workers.dev${path}`), baseEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
      expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="hello.apk"');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Content-Length')).toBe('4');
      expect(res.headers.get('ETag')).toBe('"hello-etag"');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    }
  });

  test('GET /pr-review.apk and /pr-review-mobile.apk serve their keys', async () => {
    const r1 = await worker.fetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review.apk'), baseEnv());
    expect(r1.status).toBe(200);
    expect(r1.headers.get('Content-Disposition')).toBe('attachment; filename="pr-review.apk"');
    expect(r1.headers.get('Content-Length')).toBe('5');

    const r2 = await worker.fetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review-mobile.apk'), baseEnv());
    expect(r2.status).toBe(200);
    expect(r2.headers.get('Content-Disposition')).toBe('attachment; filename="pr-review-mobile.apk"');
    expect(r2.headers.get('Content-Length')).toBe('3');
  });

  test('HEAD returns 200 with headers and empty body', async () => {
    const res = await worker.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review.apk', { method: 'HEAD' }),
      baseEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('Content-Length')).toBe('5');
    expect(await res.text()).toBe('');
  });

  test('unknown route or missing R2 object returns 404 Not found', async () => {
    const r1 = await worker.fetch(new Request('https://exact-hello-apk.sunwrobert.workers.dev/unknown.apk'), baseEnv());
    expect(r1.status).toBe(404);
    expect(await r1.text()).toBe('Not found');

    const r2 = await worker.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review-mobile.apk'),
      baseEnv({ APK: fakeBucket({}) }),
    );
    expect(r2.status).toBe(404);
    expect(await r2.text()).toBe('Not found');
  });

  test('non-GET/HEAD method on APK routes returns 405 with Allow: GET, HEAD', async () => {
    const res = await worker.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/pr-review.apk', { method: 'POST' }),
      baseEnv(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD');
    expect(await res.text()).toBe('Method not allowed');
  });
});

describe('GET /oauth/callback', () => {
  test('exchanges code + code_verifier with GitHub and redirects to prreview://oauth', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ access_token: 'gho_fake_token_123', token_type: 'bearer', scope: 'repo,read:org' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const handler = createHandler(mockFetch);
    const res = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=gh_code_abc&state=state_1234567890&code_verifier=verifier_xyz'),
      baseEnv(),
    );

    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe('https://github.com/login/oauth/access_token');
    expect(calls[0]!.init?.method).toBe('POST');
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers['Accept']).toBe('application/json');
    expect(headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(String(calls[0]!.init?.body));
    expect(body).toEqual({
      client_id: 'Iv1.testclientid',
      client_secret: 'test-client-secret-value',
      code: 'gh_code_abc',
      redirect_uri: 'https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback',
      code_verifier: 'verifier_xyz',
    });

    expect(res.status).toBe(302);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Location')).toBe('prreview://oauth?token=gho_fake_token_123&state=state_1234567890');
  });

  test('takes the PKCE verifier from the state suffix when no code_verifier param is present', async () => {
    let sent: Record<string, string> = {};
    const handler = createHandler((async (_input: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ access_token: 'gho_fake' }), { status: 200 });
    }) as typeof fetch);
    const state = 'nonce1234567890.verifierABCdef_-123';
    const res = await handler.fetch(
      new Request(`https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=c0de&state=${state}`),
      baseEnv(),
    );
    expect(sent.code_verifier).toBe('verifierABCdef_-123');
    expect(sent.code).toBe('c0de');
    expect(res.headers.get('Location')).toBe(`prreview://oauth?token=gho_fake&state=${state}`);
  });

  test('rejects missing or invalid state without calling GitHub', async () => {
    let called = false;
    const handler = createHandler((async () => {
      called = true;
      return new Response('{}');
    }) as typeof fetch);

    const r1 = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=abc'),
      baseEnv(),
    );
    expect(r1.status).toBe(302);
    expect(r1.headers.get('Location')).toContain('prreview://oauth?error=invalid_state');
    expect(called).toBe(false);

    const r2 = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=abc&state=short'),
      baseEnv(),
    );
    expect(r2.status).toBe(302);
    expect(r2.headers.get('Location')).toContain('prreview://oauth?error=invalid_state');
    expect(called).toBe(false);
  });

  test('forwards GitHub OAuth error query params to app scheme', async () => {
    const handler = createHandler();
    const res = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?error=access_denied&error_description=User+denied&state=state_1234567890'),
      baseEnv(),
    );
    expect(res.status).toBe(302);
    const loc = res.headers.get('Location')!;
    expect(loc).toContain('prreview://oauth?');
    expect(loc).toContain('error=access_denied');
    expect(loc).toContain('state=state_1234567890');
  });

  test('redirects with error when code is missing', async () => {
    const handler = createHandler();
    const res = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?state=state_1234567890'),
      baseEnv(),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('error=missing_code');
  });

  test('redirects with error when GitHub token exchange returns error JSON or non-200', async () => {
    const h1 = createHandler((async () =>
      new Response(JSON.stringify({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch);
    const r1 = await h1.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=bad&state=state_1234567890'),
      baseEnv(),
    );
    expect(r1.status).toBe(302);
    expect(r1.headers.get('Location')).toContain('error=bad_verification_code');

    const h2 = createHandler((async () => new Response('upstream error', { status: 502 })) as typeof fetch);
    const r2 = await h2.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=ok&state=state_1234567890'),
      baseEnv(),
    );
    expect(r2.status).toBe(302);
    expect(r2.headers.get('Location')).toContain('error=token_exchange_failed');
  });

  test('redirects with server_misconfigured when worker secrets are missing', async () => {
    const handler = createHandler();
    const res = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback?code=ok&state=state_1234567890'),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('error=server_misconfigured');
  });

  test('non-GET on /oauth/callback returns 405', async () => {
    const handler = createHandler();
    const res = await handler.fetch(
      new Request('https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback', { method: 'POST' }),
      baseEnv(),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
  });
});
