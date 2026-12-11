export interface R2ObjectLike {
  body: ReadableStream | null;
  size?: number | null;
  etag?: string | null;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
}

export interface Env {
  APK: R2BucketLike;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  OAUTH_CALLBACK_URL?: string;
}

const APK_ROUTES: Record<string, { key: string; filename: string }> = {
  '/': { key: 'hello.apk', filename: 'hello.apk' },
  '/hello.apk': { key: 'hello.apk', filename: 'hello.apk' },
  '/pr-review.apk': { key: 'pr-review.apk', filename: 'pr-review.apk' },
  '/pr-review-mobile.apk': { key: 'pr-review-mobile.apk', filename: 'pr-review-mobile.apk' },
};

const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const APP_REDIRECT_SCHEME = 'prreview://oauth';
const STATE_PATTERN = /^[A-Za-z0-9._~-]{8,256}$/;

function appRedirect(params: Record<string, string>): Response {
  const query = new URLSearchParams(params).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${APP_REDIRECT_SCHEME}?${query}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function handleOAuthCallback(request: Request, env: Env, fetchImpl: typeof fetch): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }

  const url = new URL(request.url);
  const state = url.searchParams.get('state') ?? '';
  const oauthError = url.searchParams.get('error');
  const oauthErrorDesc = url.searchParams.get('error_description') ?? '';
  const code = url.searchParams.get('code') ?? '';
  // GitHub returns only `code` and `state` to the callback, so the app carries
  // the PKCE verifier as the state's suffix: `<nonce>.<verifier>`.
  const dot = state.indexOf('.');
  const codeVerifier = url.searchParams.get('code_verifier') ?? (dot > 0 ? state.slice(dot + 1) : '');

  if (!STATE_PATTERN.test(state)) {
    return appRedirect({ error: 'invalid_state', error_description: 'Missing or invalid OAuth state parameter' });
  }

  if (oauthError) {
    return appRedirect({
      error: oauthError,
      ...(oauthErrorDesc ? { error_description: oauthErrorDesc } : {}),
      state,
    });
  }

  if (!code) {
    return appRedirect({ error: 'missing_code', error_description: 'Missing authorization code', state });
  }

  const clientId = env.GITHUB_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) {
    return appRedirect({ error: 'server_misconfigured', error_description: 'OAuth client credentials not configured', state });
  }

  const redirectUri = env.OAUTH_CALLBACK_URL?.trim() || `${url.origin}/oauth/callback`;
  const payload: Record<string, string> = {
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  };
  if (codeVerifier) {
    payload.code_verifier = codeVerifier;
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await fetchImpl(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'exact-hello-apk-oauth',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return appRedirect({ error: 'token_exchange_failed', error_description: 'Could not reach GitHub token endpoint', state });
  }

  if (!tokenResponse.ok) {
    return appRedirect({
      error: 'token_exchange_failed',
      error_description: `GitHub answered ${tokenResponse.status}`,
      state,
    });
  }

  let body: { access_token?: string; error?: string; error_description?: string };
  try {
    body = (await tokenResponse.json()) as { access_token?: string; error?: string; error_description?: string };
  } catch {
    return appRedirect({ error: 'invalid_response', error_description: 'Malformed response from GitHub', state });
  }

  if (body.error || !body.access_token) {
    return appRedirect({
      error: body.error ?? 'missing_token',
      ...(body.error_description ? { error_description: body.error_description } : {}),
      state,
    });
  }

  return appRedirect({ token: body.access_token, state });
}

async function handleApkRoute(request: Request, env: Env, target: { key: string; filename: string }): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const object = await env.APK.get(target.key);
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  headers.set('Content-Type', 'application/vnd.android.package-archive');
  headers.set('Content-Disposition', 'attachment; filename="' + target.filename + '"');
  headers.set('Cache-Control', 'public, max-age=3600');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (object.size != null) headers.set('Content-Length', String(object.size));
  if (object.etag) headers.set('ETag', object.etag);
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(object.body, { status: 200, headers });
}

export function createHandler(fetchImpl: typeof fetch = fetch) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/oauth/callback') {
        return handleOAuthCallback(request, env, fetchImpl);
      }
      const target = APK_ROUTES[url.pathname];
      if (!target) return new Response('Not found', { status: 404 });
      return handleApkRoute(request, env, target);
    },
  };
}

export default createHandler();
