const SHOW_DELAY_MS = 350;
const TRAILING_SHORTCUT = /^(.*?)\s{2,}(.+)$/;
const KEY_TOKEN = /^(?:Esc|Tab|Space|Enter|Home|End|PgUp|PgDn|F\d{1,2}|[⌘⇧⌥⌃←→↑↓↵⌫]|[^\s])$/i;
const KEY_SPLITTER = /(Esc|Tab|Space|Enter|Home|End|PgUp|PgDn|F\d{1,2}|[⌘⇧⌥⌃←→↑↓↵⌫]|[^\s])/gi;

function parseShortcutCombos(tail: string): string[][] | null {
  const rawCombos = tail.split(/\s*(?:\/|\bor\b)\s*/i).filter((part) => part !== '');
  if (rawCombos.length === 0 || rawCombos.length > 3) return null;
  const parsed: string[][] = [];
  for (const combo of rawCombos) {
    // Reject prose phrases (multiple words) — real combos are compact like `⌘↵`, `⇧H`, `Esc`, `g g`.
    const words = combo.trim().split(/\s+/);
    if (words.length > 2) return null;
    const keys: string[] = [];
    for (const word of words) {
      const tokens = word.match(KEY_SPLITTER);
      if (tokens == null || tokens.join('') !== word || tokens.length > 4) return null;
      if (!tokens.every((token) => KEY_TOKEN.test(token))) return null;
      // Reject ordinary multi-letter English words like "in" or "box" when they don't contain modifiers or named keys.
      if (tokens.length > 1 && tokens.every((token) => /^[a-z]$/i.test(token))) return null;
      keys.push(...tokens);
    }
    if (keys.length === 0 || keys.length > 4) return null;
    parsed.push(keys);
  }
  return parsed;
}

export function renderTooltipLabel(text: string): string {
  const escape = (value: string): string => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
  const match = text.match(TRAILING_SHORTCUT);
  if (match != null) {
    const label = (match[1] ?? '').trim();
    const combos = parseShortcutCombos((match[2] ?? '').trim());
    if (label !== '' && combos != null) {
      const keys = combos
        .map((combo) => combo.map((key) => `<kbd>${escape(key)}</kbd>`).join(''))
        .join('<span class="tip-or">/</span>');
      return `<span class="tip-text">${escape(label)}</span><span class="tip-keys">${keys}</span>`;
    }
  }
  return `<span class="tip-text">${escape(text)}</span>`;
}

function requestIdleCallbackSafe(callback: () => void): void {
  const idle = (window as unknown as { requestIdleCallback?: (fn: () => void, options?: { timeout: number }) => void }).requestIdleCallback;
  if (idle != null) idle(callback, { timeout: 200 });
  else window.setTimeout(callback, 50);
}

export function enableTooltips(): void {
  const tip = document.createElement('div');
  tip.id = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.popover = 'manual';
  document.body.append(tip);
  let timer = 0;
  let current: HTMLElement | null = null;

  const raiseAboveDialogs = (): void => {
    if (tip.matches(':popover-open')) tip.hidePopover();
    tip.showPopover();
  };

  const hide = (): void => {
    window.clearTimeout(timer);
    tip.classList.remove('show');
    current = null;
  };

  const show = (target: HTMLElement): void => {
    const text = target.dataset.tip ?? '';
    if (text === '') return;
    tip.innerHTML = renderTooltipLabel(text);
    tip.classList.remove('show');
    raiseAboveDialogs();
    tip.style.transition = 'none';
    const rect = target.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const below = rect.bottom + 8 + height < window.innerHeight;
    const top = Math.max(8, Math.min(window.innerHeight - height - 8, below ? rect.bottom + 8 : rect.top - height - 8));
    const triggerCenter = rect.left + rect.width / 2;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, triggerCenter - width / 2));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.style.transformOrigin = `${Math.round(triggerCenter - left)}px ${below ? '0' : '100%'}`;
    tip.dataset.side = below ? 'below' : 'above';
    void tip.offsetWidth;
    tip.style.transition = '';
    tip.classList.add('show');
  };

  const adopt = (element: HTMLElement): void => {
    const title = element.getAttribute('title');
    if (title == null || title === '') return;
    element.dataset.tip = title;
    element.removeAttribute('title');
    if (!element.hasAttribute('aria-label') && element.textContent?.trim() === '') element.setAttribute('aria-label', title.replace(/\s{2,}\S.*$/, '').trim());
  };

  document.querySelectorAll<HTMLElement>('[title]').forEach(adopt);
  let pending: HTMLElement[] = [];
  let scheduled = false;
  const flush = (): void => {
    scheduled = false;
    const batch = pending;
    pending = [];
    batch.forEach((node) => {
      if (!node.isConnected) return;
      adopt(node);
      node.querySelectorAll<HTMLElement>('[title]').forEach(adopt);
    });
  };
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'attributes' && mutation.target instanceof HTMLElement) adopt(mutation.target);
      mutation.addedNodes.forEach((node) => {
        if (node instanceof HTMLElement) pending.push(node);
      });
    }
    if (pending.length > 0 && !scheduled) {
      scheduled = true;
      requestIdleCallbackSafe(flush);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

  document.addEventListener('pointerover', (event) => {
    const hovered = event.target as HTMLElement;
    if (hovered.hasAttribute?.('title')) adopt(hovered);
    const target = hovered.closest<HTMLElement>('[data-tip], [title]');
    if (target?.hasAttribute('title')) adopt(target);
    if (target === current) return;
    hide();
    if (target == null || document.body.classList.contains('resizing')) return;
    current = target;
    timer = window.setTimeout(() => current === target && show(target), SHOW_DELAY_MS);
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  window.addEventListener('blur', hide);
  document.addEventListener('scroll', hide, true);
}
