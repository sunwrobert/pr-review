import { invoke } from '@tauri-apps/api/core';

const MAX_CACHED = 400;
const CONCURRENCY = 6;

const cache = new Map<string, HTMLImageElement>();
const queue: string[] = [];
let active = 0;

/** Matches GitHub repo file URLs (`github.com/o/r/blob/...`, `github.com/o/r/raw/...`, `raw.githubusercontent.com/o/r/...`) that return 404 without auth on private/internal repos. */
const GITHUB_REPO_IMAGE_PATTERN = /^https:\/\/(?:github\.com\/[^/\s]+\/[^/\s]+\/(?:blob|raw)\/|raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/)/i;

export function isGitHubRepoImageUrl(url: string): boolean {
  return GITHUB_REPO_IMAGE_PATTERN.test(url);
}

const MAX_PRIVATE_IMAGES = 160;
const privateDataUrls = new Map<string, string>();
const privateInFlight = new Map<string, Promise<string | null>>();

function loadPrivateImage(url: string): Promise<string | null> {
  const cached = privateDataUrls.get(url);
  if (cached != null) return Promise.resolve(cached);
  const existing = privateInFlight.get(url);
  if (existing != null) return existing;
  const pending = invoke<string>('github_image', { url })
    .then((dataUrl) => {
      if (!dataUrl.startsWith('data:image/')) return null;
      privateDataUrls.set(url, dataUrl);
      if (privateDataUrls.size > MAX_PRIVATE_IMAGES) {
        const oldestKey = privateDataUrls.keys().next().value;
        if (oldestKey != null) privateDataUrls.delete(oldestKey);
      }
      return dataUrl;
    })
    .catch(() => null)
    .finally(() => privateInFlight.delete(url));
  privateInFlight.set(url, pending);
  return pending;
}

/**
 * Replaces private/internal GitHub repo `<img src="https://github.com/o/r/blob/...">` URLs with authenticated
 * `data:image/...` URLs fetched via Rust's `github_image` command so private-repo screenshots and recordings display in WKWebView.
 */
export function hydratePrivateImages(root: Element): void {
  const images = [...root.querySelectorAll<HTMLImageElement>('img')];
  for (const image of images) {
    const original = image.dataset.originalSrc ?? image.getAttribute('src') ?? '';
    if (!isGitHubRepoImageUrl(original)) continue;
    image.dataset.originalSrc = original;
    const cached = privateDataUrls.get(original);
    if (cached != null) {
      if (image.src !== cached) image.src = cached;
      continue;
    }
    if (image.dataset.privateLoading === '1') continue;
    image.dataset.privateLoading = '1';
    // Clear the unauthenticated URL so WKWebView doesn't flash a broken image icon while Rust fetches it.
    image.removeAttribute('src');
    void loadPrivateImage(original).then((dataUrl) => {
      delete image.dataset.privateLoading;
      if (!image.isConnected || image.dataset.originalSrc !== original) return;
      image.src = dataUrl ?? original;
    });
  }
  const sources = [...root.querySelectorAll<HTMLSourceElement>('picture > source[srcset]')];
  for (const source of sources) {
    const original = source.dataset.originalSrcset ?? source.getAttribute('srcset') ?? '';
    if (!isGitHubRepoImageUrl(original)) continue;
    source.dataset.originalSrcset = original;
    const cached = privateDataUrls.get(original);
    if (cached != null) {
      source.srcset = cached;
      continue;
    }
    if (source.dataset.privateLoading === '1') continue;
    source.dataset.privateLoading = '1';
    void loadPrivateImage(original).then((dataUrl) => {
      delete source.dataset.privateLoading;
      if (dataUrl != null && source.isConnected && source.dataset.originalSrcset === original) {
        source.srcset = dataUrl;
      }
    });
  }
}

function pump(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const url = queue.shift();
    if (url == null || cache.has(url)) continue;
    const image = new Image();
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    cache.set(url, image);
    active += 1;
    const done = (): void => {
      active -= 1;
      pump();
    };
    image.onload = () => {
      void image.decode().catch(() => undefined).finally(done);
    };
    image.onerror = () => {
      cache.delete(url);
      done();
    };
    image.src = url;
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value ?? '');
  }
}

export function preloadImages(urls: readonly string[], isPriority = false): void {
  // Private GitHub blob/raw URLs need auth via Rust (`hydratePrivateImages`), so skip anonymous Image() preloads for them.
  const fresh = urls.filter((url) => url.startsWith('https://') && !isGitHubRepoImageUrl(url) && !cache.has(url) && !queue.includes(url));
  if (isPriority) queue.unshift(...fresh);
  else queue.push(...fresh);
  pump();
}

export function imageUrlsInHtml(html: string): string[] {
  const urls = new Set<string>();
  for (const match of html.matchAll(/<img\b[^>]*?\bsrc="(https:[^"]+)"/gi)) {
    const url = match[1]?.replace(/&amp;/g, '&');
    if (url != null) urls.add(url);
  }
  return [...urls];
}

/** Swaps freshly parsed <img> nodes for already-decoded ones with the same src (or originalSrc), so rebuilt markup doesn't flash blank. */
export function adoptImages(previous: Iterable<Element>, next: Iterable<Element>): void {
  const pool = new Map<string, HTMLImageElement[]>();
  const keyOf = (image: HTMLImageElement): string => image.dataset.originalSrc ?? image.getAttribute('src') ?? image.src;
  for (const root of previous) {
    for (const image of root.matches('img') ? [root as HTMLImageElement] : root.querySelectorAll('img')) {
      if (!image.complete || image.naturalWidth === 0) continue;
      const key = keyOf(image);
      const list = pool.get(key) ?? [];
      list.push(image);
      pool.set(key, list);
    }
  }
  if (pool.size === 0) return;
  for (const root of next) {
    for (const image of root.matches('img') ? [root as HTMLImageElement] : [...root.querySelectorAll('img')]) {
      const kept = pool.get(keyOf(image))?.shift();
      if (kept == null || kept === image) continue;
      for (const name of image.getAttributeNames()) if (name !== 'src' && name !== 'data-original-src' && kept.getAttribute(name) !== image.getAttribute(name)) kept.setAttribute(name, image.getAttribute(name) ?? '');
      image.replaceWith(kept);
    }
  }
}
