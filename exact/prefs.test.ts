import { describe, expect, test } from 'bun:test';
import { answer, clientIdConfigured, resolvePrefs, type StoredPrefs } from './app.ts';

function memoryStore(token = '') {
  const data = new Map<string, string>();
  if (token) data.set('github_token', token);
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => { data.set(key, value); },
    forget: (key: string) => { data.delete(key); },
    has: (key: string) => data.has(key),
  };
}

function memoryStorage(initial?: string) {
  const files = new Map<string, Uint8Array>();
  if (initial != null) files.set('app:/data/settings.json', new TextEncoder().encode(initial));
  return {
    fs: {
      readFile: async (path: string) => {
        const bytes = files.get(path);
        if (bytes == null) throw new Error('missing');
        return bytes;
      },
      atomicWriteFile: async (path: string, bytes: Uint8Array) => {
        files.set(path, bytes);
      },
    },
    dump(): string | null {
      const bytes = files.get('app:/data/settings.json');
      return bytes == null ? null : new TextDecoder().decode(bytes);
    },
  };
}

describe('resolvePrefs', () => {
  test('a fresh install defaults to live GitHub', () => {
    const { prefs, persist } = resolvePrefs(null, false);
    expect(prefs.mode).toBe('live');
    expect(prefs.fixturesChosen).toBe(false);
    expect(persist).toBe(false);
  });

  test('PR_REVIEW_FIXTURES=1 forces sample data without rewriting prefs', () => {
    const saved: StoredPrefs = { mode: 'live', palette: 'github', viewerLogin: 'octo' };
    const { prefs, persist } = resolvePrefs(saved, true);
    expect(prefs.mode).toBe('fixture');
    expect(prefs.palette).toBe('github');
    expect(prefs.viewerLogin).toBe('octo');
    expect(persist).toBe(false);
  });

  test('an old fixture default migrates to live', () => {
    const { prefs, persist } = resolvePrefs({ mode: 'fixture', palette: 'tokyo-night', fixtureState: 'empty' }, false);
    expect(prefs.mode).toBe('live');
    expect(prefs.palette).toBe('tokyo-night');
    expect(prefs.fixtureState).toBe('empty');
    expect(prefs.fixturesChosen).toBe(false);
    expect(persist).toBe(true);
  });

  test('an explicit debug choice of sample data is kept', () => {
    const { prefs, persist } = resolvePrefs({ mode: 'fixture', fixturesChosen: true, palette: 'default' }, false);
    expect(prefs.mode).toBe('fixture');
    expect(prefs.fixturesChosen).toBe(true);
    expect(persist).toBe(false);
  });
});

describe('live inbox and sign-in', () => {
  test('fresh storage shows the signed-out live inbox and no sample rows', async () => {
    const settings = await answer('loadSettings', [], memoryStore(), memoryStorage(), undefined);
    expect(settings.mode).toBe('live');
    expect(settings.signedIn).toBe(false);
    expect(settings.clientIdConfigured).toBe(true);
    expect(settings.fixturesEnabled).toBe(false);
    const pulls = await answer('loadPulls', [], memoryStore(), memoryStorage(), undefined);
    expect(pulls.mode).toBe('live');
    expect(pulls.state).toBe('signed_out');
    expect(pulls.pulls).toEqual([]);
  });

  test('old saved fixture prefs are rewritten to live', async () => {
    const disk = memoryStorage(JSON.stringify({ mode: 'fixture', palette: 'github', fixtureState: 'normal', viewerLogin: '' }));
    const settings = await answer('loadSettings', [], memoryStore(), disk, undefined);
    expect(settings.mode).toBe('live');
    expect(settings.palette).toBe('github');
    const saved = JSON.parse(disk.dump() ?? '{}') as StoredPrefs;
    expect(saved.mode).toBe('live');
    expect(saved.fixturesChosen).toBe(false);
    expect(disk.dump()).not.toContain('github_token');
  });

  test('saveSettings cannot turn a normal install onto sample data', async () => {
    const disk = memoryStorage();
    const saved = await answer('saveSettings', ['fixture', 'default', 'loading', ''], memoryStore(), disk, undefined);
    expect(saved.ok).toBe(true);
    const settings = await answer('loadSettings', [], memoryStore(), disk, undefined);
    expect(settings.mode).toBe('live');
    expect(settings.fixtureState).toBe('loading');
  });

  test('an explicit debug choice persists sample data', async () => {
    const disk = memoryStorage();
    await answer('saveSettings', ['fixture', 'tokyo-night', 'empty', 'chosen'], memoryStore(), disk, undefined);
    const settings = await answer('loadSettings', [], memoryStore(), disk, undefined);
    expect(settings.mode).toBe('fixture');
    expect(settings.palette).toBe('tokyo-night');
    expect(settings.fixtureState).toBe('empty');
    const pulls = await answer('loadPulls', [], memoryStore(), disk, undefined);
    expect(pulls.mode).toBe('fixture');
    expect(pulls.state).toBe('empty');
  });

  test('empty or placeholder client id refuses sign-in instead of starting OAuth', async () => {
    expect(clientIdConfigured('Ov23lichsh7Mv1B6m8aa')).toBe(true);
    expect(clientIdConfigured('')).toBe(false);
    expect(clientIdConfigured('Ov23liPLACEHOLDER')).toBe(false);

    const prev = process.env.PR_REVIEW_GITHUB_CLIENT_ID;
    try {
      for (const [i, unconfigured] of ['', 'Ov23liPLACEHOLDER'].entries()) {
        process.env.PR_REVIEW_GITHUB_CLIENT_ID = unconfigured;
        const mod = (await import(`./app.ts?unconfigured=${i}`)) as typeof import('./app.ts');
        const settings = await mod.answer('loadSettings', [], memoryStore(), memoryStorage(), undefined);
        expect(settings.clientIdConfigured).toBe(false);
        const res = await mod.answer('signInGitHub', [], memoryStore(), memoryStorage(), undefined);
        expect(res).toEqual({ ok: false, error: "Sign in with GitHub isn't set up yet", url: '' });
      }
    } finally {
      if (prev === undefined) delete process.env.PR_REVIEW_GITHUB_CLIENT_ID;
      else process.env.PR_REVIEW_GITHUB_CLIENT_ID = prev;
    }
  });

  test('sign out clears the secure token and does not write it to settings', async () => {
    const store = memoryStore('gho_test_token');
    const disk = memoryStorage(JSON.stringify({ mode: 'live', palette: 'default', fixtureState: 'normal', viewerLogin: 'octo', fixturesChosen: false }));
    const res = await answer('signOutGitHub', [], store, disk, undefined);
    expect(res.ok).toBe(true);
    expect(store.has('github_token')).toBe(false);
    const settings = await answer('loadSettings', [], store, disk, undefined);
    expect(settings.signedIn).toBe(false);
    expect(settings.viewerLogin).toBe('');
    expect(disk.dump()).not.toContain('gho_test_token');
  });
});
