type BeautifulMermaid = typeof import('beautiful-mermaid');

const MERMAID_OPTIONS = {
  bg: 'var(--bg-elev)',
  fg: 'var(--text)',
  line: 'var(--text-3)',
  accent: 'var(--accent)',
  muted: 'var(--text-3)',
  surface: 'var(--bg)',
  border: 'var(--border)',
  font: 'Inter',
  padding: 24,
  transparent: true,
} as const;

let loader: Promise<BeautifulMermaid> | null = null;
let sequence = 0;

function loadRenderer(): Promise<BeautifulMermaid> {
  loader ??= import('beautiful-mermaid');
  return loader;
}

/**
 * Strips external font @imports and unsafe markup, scopes `<style>`, and namespaces internal SVG IDs
 * so multiple diagrams on one page never collide on `<marker id="arrowhead">`.
 */
export function prepareMermaidSvg(rawSvg: string, prefix: string): string {
  const cleaned = rawSvg
    .replace(/@import\s+url\([^)]*\);?\s*/gi, '')
    .replace(/<(script|foreignObject)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
    .replace(/<svg\b/, `<svg data-mermaid-id="${prefix}"`)
    .replace(/\bsvg\s*\{/, `svg[data-mermaid-id="${prefix}"] {`);

  const ids = new Set<string>();
  for (const match of cleaned.matchAll(/\sid="([^"]+)"/g)) {
    const id = match[1];
    if (id != null) ids.add(id);
  }
  if (ids.size === 0) return cleaned;

  let scoped = cleaned;
  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = `${prefix}-${id}`;
    scoped = scoped
      .replace(new RegExp(`(\\s)id="${escaped}"`, 'g'), `$1id="${next}"`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, 'g'), `url(#${next})`)
      .replace(new RegExp(`(href|xlink:href)="#${escaped}"`, 'g'), `$1="#${next}"`);
  }
  return scoped;
}

/** Renders a Mermaid diagram to a live-themed SVG string, or returns null when invalid/unsupported. */
export async function renderMermaid(source: string): Promise<string | null> {
  const trimmed = source.trim();
  if (trimmed === '') return null;
  try {
    const { renderMermaidSVG } = await loadRenderer();
    const raw = renderMermaidSVG(trimmed, MERMAID_OPTIONS);
    if (!raw.startsWith('<svg')) return null;
    sequence += 1;
    return prepareMermaidSvg(raw, `bm-${sequence}`);
  } catch {
    return null;
  }
}

/** Replaces sanitized `<pre data-mermaid>` blocks in `root` with interactive live-themed SVG cards; keeps raw source toggleable. */
export async function hydrateMermaid(root: Element): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre[data-mermaid]:not([data-mermaid-state])')];
  if (blocks.length === 0) return;
  blocks.forEach((pre) => (pre.dataset.mermaidState = 'pending'));
  await Promise.all(
    blocks.map(async (pre) => {
      const svg = await renderMermaid(pre.textContent ?? '');
      if (!pre.isConnected) return;
      if (svg == null) {
        pre.dataset.mermaidState = 'fallback';
        return;
      }
      const wrapper = document.createElement('div');
      wrapper.className = 'mermaid-block';
      const bar = document.createElement('div');
      bar.className = 'mermaid-bar';
      bar.innerHTML = '<span class="mermaid-label">Mermaid</span><button type="button" class="mermaid-toggle">Source</button>';
      const canvas = document.createElement('div');
      canvas.className = 'mermaid-diagram';
      canvas.title = 'Click to expand diagram';
      canvas.innerHTML = svg;
      const toggle = bar.querySelector<HTMLButtonElement>('.mermaid-toggle')!;
      pre.dataset.mermaidState = 'rendered';
      pre.hidden = true;
      pre.replaceWith(wrapper);
      wrapper.append(bar, canvas, pre);
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        const showSource = pre.hidden;
        pre.hidden = !showSource;
        canvas.hidden = showSource;
        toggle.textContent = showSource ? 'Diagram' : 'Source';
      });
    }),
  );
}
