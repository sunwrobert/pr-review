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
const privateBlobUrls = new Map<string, string>();
const privateInFlight = new Map<string, Promise<string | null>>();

function dataUrlToBlobUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, comma);
  const mime = /^data:([^;]+)/.exec(header)?.[1] ?? 'application/octet-stream';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function loadPrivateImage(url: string): Promise<string | null> {
  const cached = privateBlobUrls.get(url);
  if (cached != null) return Promise.resolve(cached);
  const existing = privateInFlight.get(url);
  if (existing != null) return existing;
  const pending = invoke<string>('github_image', { url })
    .then((dataUrl) => {
      const blobUrl = dataUrl.startsWith('data:') ? dataUrlToBlobUrl(dataUrl) : dataUrl;
      privateBlobUrls.set(url, blobUrl);
      if (privateBlobUrls.size > MAX_PRIVATE_IMAGES) {
        const oldestKey = privateBlobUrls.keys().next().value;
        if (oldestKey != null) {
          const oldestUrl = privateBlobUrls.get(oldestKey);
          privateBlobUrls.delete(oldestKey);
          if (oldestUrl?.startsWith('blob:')) URL.revokeObjectURL(oldestUrl);
        }
      }
      return blobUrl;
    })
    .catch(() => null)
    .finally(() => privateInFlight.delete(url));
  privateInFlight.set(url, pending);
  return pending;
}

/**
 * Replaces private/internal GitHub repo `<img src="https://github.com/o/r/blob/...">` URLs with authenticated
 * `blob:` URLs fetched via Rust's `github_image` command so private-repo screenshots and recordings display in WKWebView.
 */
export function hydratePrivateImages(root: Element): void {
  const images = [...root.querySelectorAll<HTMLImageElement>('img')];
  for (const image of images) {
    const original = image.dataset.originalSrc ?? image.getAttribute('src') ?? '';
    if (!isGitHubRepoImageUrl(original)) continue;
    image.dataset.originalSrc = original;
    const cached = privateBlobUrls.get(original);
    if (cached != null) {
      if (image.src !== cached) image.src = cached;
      continue;
    }
    if (image.dataset.privateLoading === '1') continue;
    image.dataset.privateLoading = '1';
    void loadPrivateImage(original).then((blobUrl) => {
      delete image.dataset.privateLoading;
      if (blobUrl != null && image.isConnected && image.dataset.originalSrc === original) {
        image.src = blobUrl;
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
