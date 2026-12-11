// PR Review data module: live GitHub by default, plus fixture mode for
// debug/bench builds (`PR_REVIEW_FIXTURES=1`). OAuth PKCE tokens stay in the
// Keystore-backed secret store (`secret.keep github_token`). Tokens are never
// written to settings, never logged, and never committed.

import type { Answer, Result, Sources } from './app.contract.d.ts';
import { lazyFileRows, shapeDiff, type ShapedDiff } from './diffshape.ts';
import { fixtureDiff, generateBodyMarkdown, generatePulls, type FixturePull } from './fixturelib.ts';
import {
  APP_CALLBACK,
  authorizeUrl,
  closePull,
  dequeuePull,
  exchangeOAuthCode,
  idFromUrl,
  inbox,
  liveId,
  mergePull,
  newOAuthState,
  parseLiveId,
  pullDetail,
  pullPatch,
  readCallback,
  rollup,
  submitReview,
  type Http,
  type InboxPull,
  type ReviewComment,
  type ReviewEvent,
} from './github.ts';

declare function openAuthSession(url: string, options: { callback: string; state: string }): Promise<string>;

export const grants = [
  'net.fetch https://api.github.com',
  'net.fetch https://github.com',
  'net.fetch https://patch-diff.githubusercontent.com',
  'net.fetch https://pr-review.sunwrobert.workers.dev',
  'auth.session https://github.com',
  'auth.callback prreview://oauth',
  'secret.keep github_token',
  'fs.read app:/data/settings.json',
  'fs.write app:/data/settings.json',
].join('\n');

const GITHUB_CLIENT_ID = import.meta.env.PR_REVIEW_GITHUB_CLIENT_ID ?? 'Ov23lichsh7Mv1B6m8aa';
const PR_REVIEW_FIXTURES = import.meta.env.PR_REVIEW_FIXTURES ?? '';
const PLACEHOLDER_CLIENT_ID = 'Ov23liPLACEHOLDER';
const FIXTURES_FLAG = PR_REVIEW_FIXTURES === '1';
const SIGN_IN_UNAVAILABLE = "Sign in with GitHub isn't set up yet";
const TOKEN_KEY = 'github_token';
const SETTINGS_FILE = 'app:/data/settings.json';
const FIXTURE_NOW_MS = Date.parse('2026-09-26T12:00:00Z');
const FIXTURE_COUNT = 400;

export function clientIdConfigured(id = GITHUB_CLIENT_ID): boolean {
  const trimmed = id.trim();
  return trimmed !== '' && trimmed !== PLACEHOLDER_CLIENT_ID;
}

type PullRow = Result<'loadPulls'>['pulls'][number];
type Store = Parameters<Answer>[2];
type Storage = Parameters<Answer>[3];

interface Prefs {
  mode: 'fixture' | 'live';
  palette: 'default' | 'github' | 'tokyo-night';
  fixtureState: 'normal' | 'loading' | 'empty' | 'error';
  viewerLogin: string;
  /** True only when sample data was explicitly chosen in a debug build. */
  fixturesChosen: boolean;
}

export interface StoredPrefs {
  mode?: string;
  palette?: string;
  fixtureState?: string;
  viewerLogin?: string;
  fixturesChosen?: boolean;
}

function paletteOf(value: string | undefined): Prefs['palette'] {
  return value === 'github' || value === 'tokyo-night' ? value : 'default';
}

function fixtureStateOf(value: string | undefined): Prefs['fixtureState'] {
  return value === 'loading' || value === 'empty' || value === 'error' ? value : 'normal';
}

/**
 * Fresh installs are live. `PR_REVIEW_FIXTURES=1` forces sample data for
 * e2e/bench without rewriting the saved choice. An old file that still says
 * fixture from the previous default is migrated to live unless `fixturesChosen`
 * records an explicit debug choice.
 */
export function resolvePrefs(raw: StoredPrefs | null, fixturesFlag: boolean): { prefs: Prefs; persist: boolean } {
  const palette = paletteOf(raw?.palette);
  const fixtureState = fixtureStateOf(raw?.fixtureState);
  const viewerLogin = typeof raw?.viewerLogin === 'string' ? raw.viewerLogin : '';
  const fixturesChosen = raw?.fixturesChosen === true;
  if (fixturesFlag) {
    return {
      prefs: { mode: 'fixture', palette, fixtureState, viewerLogin, fixturesChosen },
      persist: false,
    };
  }
  if (raw?.mode === 'fixture' && !fixturesChosen) {
    return {
      prefs: { mode: 'live', palette, fixtureState, viewerLogin, fixturesChosen: false },
      persist: true,
    };
  }
  const mode: Prefs['mode'] = raw?.mode === 'fixture' && fixturesChosen ? 'fixture' : 'live';
  return {
    prefs: { mode, palette, fixtureState, viewerLogin, fixturesChosen: mode === 'fixture' && fixturesChosen },
    persist: false,
  };
}

async function readPrefs(storage: Storage): Promise<Prefs> {
  let raw: StoredPrefs | null = null;
  try {
    const bytes = await storage.fs.readFile(SETTINGS_FILE);
    raw = JSON.parse(new TextDecoder().decode(bytes)) as StoredPrefs;
  } catch {
    raw = null;
  }
  const resolved = resolvePrefs(raw, FIXTURES_FLAG);
  if (resolved.persist) await writePrefs(storage, resolved.prefs);
  return resolved.prefs;
}

async function writePrefs(storage: Storage, prefs: Prefs): Promise<void> {
  await storage.fs.atomicWriteFile(SETTINGS_FILE, new TextEncoder().encode(JSON.stringify(prefs)));
}

function readToken(store: Store): string {
  return store.get(TOKEN_KEY) ?? '';
}

const liveHttp: Http = (url, init) => fetch(url, { ...init, exactTimeout: 30_000 } as RequestInit);

// --- fixture state (in-memory per session) -----------------------------------

let fixturePulls: FixturePull[] | null = null;
const fixtureDequeued = new Set<string>();
const fixtureReviewOverrides = new Map<string, string>();
const liveHeadSha = new Map<string, string>();
const diffCache = new Map<string, ShapedDiff>();

/** Recorded fixture actions for tests and benchmark verification. */
export const fixtureComments: { pullId: string; body: string }[] = [];
export const fixtureApprovals: string[] = [];
export const fixtureReviews: { pullId: string; event: string; body: string; comments: ReviewComment[] }[] = [];
export const fixtureBulkActions: { action: string; ids: string[] }[] = [];

function pullsFixture(): FixturePull[] {
  fixturePulls ??= generatePulls(FIXTURE_COUNT);
  return fixturePulls!;
}

function relativeLabel(iso: string, nowMs: number): string {
  const delta = Math.max(0, nowMs - Date.parse(iso));
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function fixtureToRow(pull: FixturePull): PullRow {
  const review = fixtureReviewOverrides.get(pull.id) ?? pull.reviewDecision ?? '';
  return {
    id: pull.id,
    number: pull.number,
    title: pull.title,
    repo: pull.repository.nameWithOwner,
    author: pull.author.login,
    branch: pull.headRefName,
    additions: pull.additions,
    deletions: pull.deletions,
    changedFiles: pull.changedFiles,
    checkState: pull.commits.nodes[0]?.commit.statusCheckRollup?.state ?? '',
    review,
    draft: pull.isDraft,
    queued: pull.mergeQueueEntry != null,
    bucket: pull.bucket,
    updatedLabel: relativeLabel(pull.updatedAt, FIXTURE_NOW_MS),
  };
}

function liveToRow(pull: InboxPull, bucket: 'review_requests' | 'my_open_prs'): PullRow {
  return {
    id: liveId(pull.repository.nameWithOwner, pull.number),
    number: pull.number,
    title: pull.title,
    repo: pull.repository.nameWithOwner,
    author: pull.author?.login ?? '',
    branch: pull.headRefName,
    additions: pull.additions,
    deletions: pull.deletions,
    changedFiles: pull.changedFiles,
    checkState: pull.commits.nodes[0]?.commit.statusCheckRollup?.state ?? '',
    review: pull.reviewDecision ?? '',
    draft: pull.isDraft,
    queued: pull.mergeQueueEntry != null,
    bucket,
    updatedLabel: pull.updatedAt.slice(0, 10),
  };
}

function fixtureShapedDiff(pullId: string): ShapedDiff {
  const cached = diffCache.get(pullId);
  if (cached != null) return cached;
  const pull = pullsFixture().find((candidate) => candidate.id === pullId);
  const patch = pull == null ? '' : fixtureDiff(pull);
  const shaped = shapeDiff(pullId, patch, false);
  if (diffCache.size >= 24) diffCache.delete(diffCache.keys().next().value!);
  diffCache.set(pullId, shaped);
  return shaped;
}

function regenerateFixturePatch(pullId: string): string | null {
  const pull = pullsFixture().find((candidate) => candidate.id === pullId);
  return pull == null ? null : fixtureDiff(pull);
}

// --- sources -----------------------------------------------------------------

const sources: Sources = {
  loadSettings: async (_args, store, storage) => {
    const prefs = await readPrefs(storage);
    const signedIn = readToken(store) !== '';
    return {
      mode: prefs.mode,
      signedIn,
      viewerLogin: signedIn ? prefs.viewerLogin : '',
      palette: prefs.palette,
      fixtureState: prefs.fixtureState,
      clientIdConfigured: clientIdConfigured(),
      fixturesEnabled: FIXTURES_FLAG,
    };
  },

  saveSettings: async ([mode, palette, fixtureState, chosen], _store, storage) => {
    const current = await readPrefs(storage);
    const fixturesChosen = chosen === 'chosen' ? true : current.fixturesChosen;
    let nextMode: Prefs['mode'] = mode === 'live' ? 'live' : 'fixture';
    if (!FIXTURES_FLAG && nextMode === 'fixture' && !fixturesChosen) nextMode = 'live';
    const next: Prefs = {
      mode: nextMode,
      palette: paletteOf(palette),
      fixtureState: fixtureStateOf(fixtureState),
      viewerLogin: current.viewerLogin,
      fixturesChosen: nextMode === 'fixture' && fixturesChosen,
    };
    await writePrefs(storage, next);
    return { ok: true, error: '', url: '' };
  },

  signInGitHub: async (_args, store, storage) => {
    if (!clientIdConfigured()) return { ok: false, error: SIGN_IN_UNAVAILABLE, url: '' };
    const { state, verifier } = newOAuthState();
    const url = await authorizeUrl(GITHUB_CLIENT_ID, state, verifier);
    let callbackUrl: string;
    try {
      callbackUrl = await openAuthSession(url, { callback: APP_CALLBACK, state });
    } catch (e: unknown) {
      const status = (e as { status?: number })?.status;
      return {
        ok: false,
        error: status === 499 ? 'Sign-in cancelled' : `Sign-in could not open (${status ?? 'unavailable'})`,
        url: '',
      };
    }
    const parsed = readCallback(callbackUrl, state);
    if ('error' in parsed) return { ok: false, error: parsed.error, url: '' };
    const exchanged = await exchangeOAuthCode(liveHttp, parsed.code, verifier);
    if ('error' in exchanged) return { ok: false, error: exchanged.error, url: '' };
    // Never log or write token to settings.json; store only in Keystore-backed secret store.
    store.set(TOKEN_KEY, exchanged.token);
    let login = '';
    try {
      const me = await liveHttp('https://api.github.com/user', {
        method: 'GET',
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          authorization: `Bearer ${exchanged.token}`,
        },
      });
      if (me.ok) login = ((await me.json()) as { login?: string }).login ?? '';
    } catch {
      login = '';
    }
    const prefs = await readPrefs(storage);
    await writePrefs(storage, { ...prefs, mode: 'live', viewerLogin: login });
    return { ok: true, error: '', url: '' };
  },

  signOutGitHub: async (_args, store, storage) => {
    store.forget(TOKEN_KEY);
    const prefs = await readPrefs(storage);
    await writePrefs(storage, { ...prefs, viewerLogin: '' });
    return { ok: true, error: '', url: '' };
  },

  resolvePublicPr: async ([ref]) => {
    const id = idFromUrl(String(ref));
    if (!id) return { ok: false, error: 'Use owner/repo#123 or a GitHub PR URL', url: '' };
    return { ok: true, error: '', url: `/pr/${id}` };
  },

  loadPulls: async (_args, store, storage) => {
    const prefs = await readPrefs(storage);
    if (prefs.mode === 'live') {
      const token = readToken(store);
      if (!token) {
        return {
          pulls: [],
          mode: 'live',
          state: 'signed_out',
          reviewCount: 0,
          authoredCount: 0,
          note: 'Sign in to load your pull requests, or open any public PR from Settings.',
        };
      }
      const data = await inbox(liveHttp, token);
      if (data.viewer && data.viewer !== prefs.viewerLogin) {
        await writePrefs(storage, { ...prefs, viewerLogin: data.viewer });
      }
      const reviewRows = data.review.map((p) => liveToRow(p, 'review_requests'));
      const authoredRows = data.authored.map((p) => liveToRow(p, 'my_open_prs'));
      return {
        pulls: [...reviewRows, ...authoredRows],
        mode: 'live',
        state: reviewRows.length + authoredRows.length === 0 ? 'empty' : 'normal',
        reviewCount: reviewRows.length,
        authoredCount: authoredRows.length,
        note: '',
      };
    }

    if (prefs.fixtureState === 'loading') {
      return { pulls: [], mode: 'fixture', state: 'loading', reviewCount: 0, authoredCount: 0, note: '' };
    }
    if (prefs.fixtureState === 'empty') {
      return { pulls: [], mode: 'fixture', state: 'empty', reviewCount: 0, authoredCount: 0, note: '' };
    }
    if (prefs.fixtureState === 'error') {
      return {
        pulls: [],
        mode: 'fixture',
        state: 'error',
        reviewCount: 0,
        authoredCount: 0,
        note: 'GitHub API unreachable (simulated offline / invalid token error).',
      };
    }

    const active = pullsFixture().filter((p) => !fixtureDequeued.has(p.id)).map(fixtureToRow);
    const reviewCount = active.filter((p) => p.bucket === 'review_requests').length;
    const authoredCount = active.filter((p) => p.bucket === 'my_open_prs').length;
    return {
      pulls: active,
      mode: 'fixture',
      state: 'normal',
      reviewCount,
      authoredCount,
      note: '',
    };
  },

  loadDetail: async ([id], store) => {
    const live = parseLiveId(String(id));
    if (live != null) {
      const token = readToken(store);
      const { pull, checks, reviewers } = await pullDetail(liveHttp, token, live.repo, live.number);
      liveHeadSha.set(String(id), pull.head.sha);
      return {
        id: String(id),
        number: pull.number,
        title: pull.title,
        repo: live.repo,
        url: pull.html_url,
        author: pull.user?.login ?? '',
        branch: `${pull.head.ref} → ${pull.base.ref}`,
        bodyMarkdown: pull.body ?? '',
        additions: pull.additions,
        deletions: pull.deletions,
        changedFiles: pull.changed_files,
        review: pull.merged ? 'MERGED' : (reviewers.find((r) => r.state === 'CHANGES_REQUESTED')?.state
          ?? reviewers.find((r) => r.state === 'APPROVED')?.state ?? ''),
        checkState: rollup(checks),
        checks: checks.map((c, i) => ({ id: `c${i}`, name: c.name, state: c.state, detail: c.detail })),
        reviewers: reviewers.map((r, i) => ({ id: `r${i}`, login: r.login, state: r.state })),
      };
    }

    const pull = pullsFixture().find((candidate) => candidate.id === id);
    if (pull == null) throw new Error('no such fixture pull');
    const review = fixtureReviewOverrides.get(pull.id) ?? pull.reviewDecision ?? '';
    return {
      id: pull.id,
      number: pull.number,
      title: pull.title,
      repo: pull.repository.nameWithOwner,
      url: pull.url,
      author: pull.author.login,
      branch: `${pull.headRefName} → ${pull.baseRefName}`,
      bodyMarkdown: generateBodyMarkdown(pull),
      additions: pull.additions,
      deletions: pull.deletions,
      changedFiles: pull.changedFiles,
      review,
      checkState: pull.commits.nodes[0]?.commit.statusCheckRollup?.state ?? '',
      checks: pull.checks.map((c, i) => ({
        id: `c${i}`,
        name: c.name,
        state: c.status !== 'COMPLETED' ? 'pending' : c.conclusion === 'SUCCESS' ? 'success' : c.conclusion === 'FAILURE' ? 'failure' : 'neutral',
        detail: c.detail,
      })),
      reviewers: pull.reviewers.map((r, i) => ({ id: `r${i}`, login: r.login, state: r.state })),
    };
  },

  loadDiff: async ([id], store) => {
    const live = parseLiveId(String(id));
    if (live != null) {
      const token = readToken(store);
      const patch = await pullPatch(liveHttp, token, live.repo, live.number);
      const shaped = shapeDiff(String(id), patch, true);
      diffCache.set(String(id), shaped);
      return shaped.data;
    }
    return fixtureShapedDiff(String(id)).data;
  },

  loadLazyRows: async ([id, keys]) => {
    const live = parseLiveId(String(id)) != null;
    const shaped = live ? diffCache.get(String(id)) ?? fixtureShapedDiff(String(id)) : fixtureShapedDiff(String(id));
    const regenerated = shaped.patch == null && !live ? regenerateFixturePatch(String(id)) : null;
    const wanted = String(keys).split(',').filter((part) => part !== '').map(Number);
    return {
      pullId: String(id),
      files: wanted.flatMap((index) => {
        if (shaped.scans[index] == null) return [];
        return [{ fileIndex: index, rows: lazyFileRows(shaped, index, regenerated) }];
      }),
    };
  },

  submitPrReview: async ([id, eventRaw, body, commentsJson], store) => {
    const event: ReviewEvent = eventRaw === 'APPROVE' || eventRaw === 'REQUEST_CHANGES' ? eventRaw : 'COMMENT';
    let comments: ReviewComment[] = [];
    try {
      const parsed = JSON.parse(String(commentsJson || '[]')) as ReviewComment[];
      if (Array.isArray(parsed)) comments = parsed;
    } catch {
      comments = [];
    }

    const live = parseLiveId(String(id));
    if (live != null) {
      const token = readToken(store);
      if (!token) return { ok: false, error: 'Sign in with GitHub to submit reviews', url: '' };
      try {
        const created = await submitReview(liveHttp, token, live.repo, live.number, liveHeadSha.get(String(id)) ?? '', event, String(body), comments);
        return { ok: true, error: '', url: created.html_url ?? '' };
      } catch (e: unknown) {
        return { ok: false, error: (e as Error).message || 'Review submission failed', url: '' };
      }
    }

    fixtureReviews.push({ pullId: String(id), event, body: String(body), comments });
    if (event === 'APPROVE') {
      fixtureApprovals.push(String(id));
      fixtureReviewOverrides.set(String(id), 'APPROVED');
    } else if (event === 'REQUEST_CHANGES') {
      fixtureReviewOverrides.set(String(id), 'CHANGES_REQUESTED');
    } else if (String(body).trim() !== '') {
      fixtureComments.push({ pullId: String(id), body: String(body) });
    }
    return { ok: true, error: '', url: '' };
  },

  runBulkAction: async ([action, idsJson], store) => {
    let ids: string[] = [];
    try {
      const parsed = JSON.parse(String(idsJson || '[]')) as string[];
      if (Array.isArray(parsed)) ids = parsed;
    } catch {
      ids = [];
    }
    if (ids.length === 0) return { ok: false, error: 'No pull requests selected', url: '' };

    const liveIds = ids.map((id) => ({ id, parsed: parseLiveId(id) })).filter((x) => x.parsed != null);
    if (liveIds.length > 0) {
      const token = readToken(store);
      if (!token) return { ok: false, error: 'Sign in with GitHub first', url: '' };
      let okCount = 0;
      const errors: string[] = [];
      for (const item of liveIds) {
        const { repo, number } = item.parsed!;
        try {
          if (action === 'approve') await submitReview(liveHttp, token, repo, number, '', 'APPROVE', '', []);
          else if (action === 'merge') await mergePull(liveHttp, token, repo, number);
          else if (action === 'close') await closePull(liveHttp, token, repo, number);
          else if (action === 'dequeue') await dequeuePull(liveHttp, token, repo, number);
          okCount += 1;
        } catch (e: unknown) {
          errors.push(`#${number}: ${(e as Error).message}`);
        }
      }
      if (errors.length > 0) return { ok: okCount > 0, error: `${okCount}/${liveIds.length} succeeded (${errors[0]})`, url: '' };
      return { ok: true, error: '', url: '' };
    }

    fixtureBulkActions.push({ action: String(action), ids });
    for (const id of ids) {
      if (action === 'approve') {
        fixtureApprovals.push(id);
        fixtureReviewOverrides.set(id, 'APPROVED');
      } else if (action === 'dequeue' || action === 'close' || action === 'merge') {
        fixtureDequeued.add(id);
      }
    }
    return { ok: true, error: '', url: '' };
  },
};

export const answer: Answer = (source, args, store, storage, native) => sources[source](args, store, storage, native);
