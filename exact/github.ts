// Live GitHub REST/GraphQL calls. Every function takes the transport (`Http`)
// and the token, so tests drive them against a mocked HTTP layer and assert
// the exact request shapes. An empty token sends no Authorization header:
// public pulls read unauthenticated.

export type Http = (url: string, init: RequestInit) => Promise<Response>;

export const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function failure(response: Response): Promise<GitHubError> {
  let message = '';
  try {
    message = ((await response.json()) as { message?: string }).message ?? '';
  } catch {
    message = '';
  }
  const hint = response.status === 401 ? 'Sign in again: GitHub rejected the token'
    : response.status === 403 || response.status === 429 ? 'GitHub rate limit or permission refused'
      : response.status === 404 ? 'Not found (private repo without access?)'
        : `GitHub answered ${response.status}`;
  return new GitHubError(response.status, message ? `${hint}: ${message}` : hint);
}

export async function rest<T>(http: Http, token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await http(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: headers(token, init.body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) throw await failure(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function graphql<T>(http: Http, token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  if (!token) throw new GitHubError(401, 'Sign in with GitHub to load your pull requests');
  const response = await http(`${API}/graphql`, {
    method: 'POST',
    headers: headers(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length) throw new GitHubError(200, body.errors.map((e) => e.message).join('; '));
  return body.data as T;
}

// --- ids ---------------------------------------------------------------------

/** A live pull's route id: `gh~owner~repo~number`, safe in a path segment. */
export function liveId(repo: string, number: number): string {
  return `gh~${repo.replace('/', '~')}~${number}`;
}

export function parseLiveId(id: string): { repo: string; number: number } | null {
  const match = /^gh~([^~]+)~([^~]+)~(\d+)$/.exec(id);
  return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : null;
}

/** `https://github.com/o/r/pull/12`, `o/r#12` or `o/r/pull/12` → a live id. */
export function idFromUrl(text: string): string | null {
  const trimmed = text.trim();
  const match = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+)(?:\/pull\/|#)(\d+)/.exec(trimmed);
  return match ? liveId(`${match[1]}/${match[2]}`, Number(match[3])) : null;
}

// --- inbox -------------------------------------------------------------------

export interface InboxPull {
  nodeId: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  baseRefName: string;
  reviewDecision: string | null;
  mergeQueueEntry: { position: number } | null;
  author: { login: string } | null;
  repository: { nameWithOwner: string };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

export const REVIEW_QUERY = 'is:pr is:open review-requested:@me archived:false';
export const AUTHORED_QUERY = 'is:pr is:open author:@me archived:false';

const PULL_FIELDS = `... on PullRequest { id number title url isDraft updatedAt additions deletions changedFiles headRefName baseRefName reviewDecision
  mergeQueueEntry { position } author { login } repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }`;

export const INBOX_QUERY = `query Inbox($review: String!, $authored: String!) {
  viewer { login }
  review: search(query: $review, type: ISSUE, first: 50) { issueCount nodes { ${PULL_FIELDS} } }
  authored: search(query: $authored, type: ISSUE, first: 50) { issueCount nodes { ${PULL_FIELDS} } }
}`;

export async function inbox(http: Http, token: string): Promise<{ viewer: string; review: InboxPull[]; authored: InboxPull[] }> {
  const data = await graphql<{ viewer: { login: string }; review: { nodes: InboxPull[] }; authored: { nodes: InboxPull[] } }>(
    http, token, INBOX_QUERY, { review: REVIEW_QUERY, authored: AUTHORED_QUERY });
  const pulls = (nodes: InboxPull[]) => nodes.filter((node) => node && typeof node.number === 'number');
  return { viewer: data.viewer.login, review: pulls(data.review.nodes), authored: pulls(data.authored.nodes) };
}

// --- detail ------------------------------------------------------------------

export interface RestPull {
  node_id: string;
  number: number;
  title: string;
  html_url: string;
  body: string | null;
  state: string;
  draft: boolean;
  merged: boolean;
  user: { login: string } | null;
  head: { ref: string; sha: string; label: string };
  base: { ref: string };
  additions: number;
  deletions: number;
  changed_files: number;
  requested_reviewers: { login: string }[];
}

export interface Check { name: string; state: 'success' | 'failure' | 'pending' | 'neutral'; detail: string }
export interface Reviewer { login: string; state: string }

export interface PullDetail {
  pull: RestPull;
  checks: Check[];
  reviewers: Reviewer[];
}

interface CheckRun { name: string; status: string; conclusion: string | null; output?: { title?: string | null } }
interface StatusContext { context: string; state: string; description: string | null }
interface Review { user: { login: string } | null; state: string }

function checkState(status: string, conclusion: string | null): Check['state'] {
  if (status !== 'completed') return 'pending';
  if (conclusion === 'success') return 'success';
  if (conclusion === 'neutral' || conclusion === 'skipped') return 'neutral';
  return 'failure';
}

export function rollup(checks: Check[]): string {
  if (checks.some((c) => c.state === 'failure')) return 'FAILURE';
  if (checks.some((c) => c.state === 'pending')) return 'PENDING';
  return checks.length ? 'SUCCESS' : '';
}

export async function pullDetail(http: Http, token: string, repo: string, number: number): Promise<PullDetail> {
  const pull = await rest<RestPull>(http, token, `/repos/${repo}/pulls/${number}`);
  const [runs, status, reviews] = await Promise.all([
    rest<{ check_runs: CheckRun[] }>(http, token, `/repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=100`).catch(() => ({ check_runs: [] })),
    rest<{ statuses: StatusContext[] }>(http, token, `/repos/${repo}/commits/${pull.head.sha}/status`).catch(() => ({ statuses: [] })),
    rest<Review[]>(http, token, `/repos/${repo}/pulls/${number}/reviews?per_page=100`).catch(() => [] as Review[]),
  ]);
  const checks: Check[] = [
    ...runs.check_runs.map((run) => ({ name: run.name, state: checkState(run.status, run.conclusion), detail: run.output?.title ?? run.conclusion ?? run.status })),
    ...status.statuses.map((s) => ({ name: s.context, state: (s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure') as Check['state'], detail: s.description ?? s.state })),
  ];
  // The latest decisive review per person, then everyone still requested.
  const latest = new Map<string, string>();
  for (const review of reviews) {
    const login = review.user?.login;
    if (!login || review.state === 'PENDING' || review.state === 'DISMISSED') continue;
    if (review.state === 'COMMENTED' && latest.has(login)) continue;
    latest.set(login, review.state);
  }
  for (const requested of pull.requested_reviewers ?? []) latest.set(requested.login, 'PENDING');
  return { pull, checks, reviewers: [...latest].map(([login, state]) => ({ login, state })) };
}

// --- files -------------------------------------------------------------------

export interface PullFile { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string }

/** Every changed file (GitHub's files API serves at most 3,000, 100 per page). */
export async function pullFiles(http: Http, token: string, repo: string, number: number, maxPages = 30): Promise<PullFile[]> {
  const files: PullFile[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await rest<PullFile[]>(http, token, `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  return files;
}

/** Rebuild one unified patch from the files API so the diff scanner reads it. */
export function filesToPatch(files: PullFile[]): string {
  return files.map((file) => {
    const from = file.previous_filename ?? file.filename;
    const rename = file.status === 'renamed' && file.previous_filename ? `rename from ${from}\nrename to ${file.filename}\n` : '';
    const body = file.patch ?? `Binary files a/${from} and b/${file.filename} differ`;
    return `diff --git a/${from} b/${file.filename}\n${rename}--- a/${from}\n+++ b/${file.filename}\n${body}\n`;
  }).join('');
}

// --- writes ------------------------------------------------------------------

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export interface ReviewComment { path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string }

export function reviewPayload(commitId: string, event: ReviewEvent, body: string, comments: ReviewComment[]): Record<string, unknown> {
  return {
    ...(commitId ? { commit_id: commitId } : {}),
    event,
    ...(body ? { body } : {}),
    ...(comments.length ? { comments: comments.map(({ path, line, side, body: text }) => ({ path, line, side, body: text })) } : {}),
  };
}

/** One review carrying the pending inline comments: POST /pulls/{n}/reviews. */
export async function submitReview(http: Http, token: string, repo: string, number: number, commitId: string, event: ReviewEvent, body: string, comments: ReviewComment[]): Promise<{ html_url: string; state: string }> {
  return rest(http, token, `/repos/${repo}/pulls/${number}/reviews`, { method: 'POST', body: reviewPayload(commitId, event, body, comments) });
}

export async function mergePull(http: Http, token: string, repo: string, number: number): Promise<void> {
  await rest(http, token, `/repos/${repo}/pulls/${number}/merge`, { method: 'PUT', body: { merge_method: 'squash' } });
}

export async function closePull(http: Http, token: string, repo: string, number: number): Promise<void> {
  await rest(http, token, `/repos/${repo}/pulls/${number}`, { method: 'PATCH', body: { state: 'closed' } });
}

export const DEQUEUE_MUTATION = 'mutation Dequeue($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }';

export async function dequeuePull(http: Http, token: string, repo: string, number: number): Promise<void> {
  const pull = await rest<RestPull>(http, token, `/repos/${repo}/pulls/${number}`);
  await graphql(http, token, DEQUEUE_MUTATION, { id: pull.node_id });
}

// --- OAuth (app side) --------------------------------------------------------

export const OAUTH_AUTHORIZE = 'https://github.com/login/oauth/authorize';
export const OAUTH_CALLBACK = 'https://exact-hello-apk.sunwrobert.workers.dev/oauth/callback';
export const APP_CALLBACK = 'prreview://oauth';
export const OAUTH_SCOPE = 'repo read:org';

export function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** State is `<nonce>.<verifier>`: GitHub hands the worker only code and state,
 * and the worker needs the verifier for the PKCE exchange. */
export function newOAuthState(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): { state: string; verifier: string } {
  const verifier = base64url(random(32));
  return { state: `${base64url(random(16))}.${verifier}`, verifier };
}

export async function authorizeUrl(clientId: string, state: string, verifier: string): Promise<string> {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: OAUTH_CALLBACK,
    scope: OAUTH_SCOPE,
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
    allow_signup: 'false',
  });
  return `${OAUTH_AUTHORIZE}?${params.toString()}`;
}

/** Read the worker's `prreview://oauth?token=…&state=…` (or `?error=…`) redirect. */
export function readCallback(url: string, expectedState: string): { token: string } | { error: string } {
  const query = url.includes('?') ? url.slice(url.indexOf('?') + 1).split('#')[0]! : '';
  const params = new URLSearchParams(query);
  if (params.get('state') !== expectedState) return { error: 'Sign-in state did not match; try again' };
  const error = params.get('error');
  if (error) return { error: params.get('error_description') ? `${error}: ${params.get('error_description')}` : error };
  const token = params.get('token') ?? '';
  return token ? { token } : { error: 'GitHub sent no token' };
}
