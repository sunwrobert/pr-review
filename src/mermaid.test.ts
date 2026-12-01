import { describe, expect, test } from 'bun:test';
import { prepareMermaidSvg, renderMermaid } from './mermaid';

describe('prepareMermaidSvg', () => {
  test('strips external font imports, unsafe tags/handlers, and namespaces SVG IDs', () => {
    const raw = `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url('https://fonts.googleapis.com/css2?family=Inter'); svg { --_line: red; }</style><defs><marker id="arrowhead"></marker></defs><path marker-end="url(#arrowhead)" onclick="alert(1)" /><script>alert(2)</script></svg>`;
    const out = prepareMermaidSvg(raw, 'bm-9');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('onclick');
    expect(out).toContain('data-mermaid-id="bm-9"');
    expect(out).toContain('svg[data-mermaid-id="bm-9"] {');
    expect(out).toContain('id="bm-9-arrowhead"');
    expect(out).toContain('url(#bm-9-arrowhead)');
  });
});

describe('renderMermaid', () => {
  test('renders supported diagram types with theme CSS variables and unique IDs', async () => {
    const flow = await renderMermaid('flowchart LR\n  A[Open] --> B{Approved?}\n  B -->|Yes| C[Merge]');
    const seq = await renderMermaid('sequenceDiagram\n  Client->>GitHub: GET /diff\n  GitHub-->>Client: 304 Not Modified');
    const state = await renderMermaid('stateDiagram-v2\n  [*] --> Open\n  Open --> Queued\n  Queued --> Merged');
    for (const svg of [flow, seq, state]) {
      expect(svg).not.toBeNull();
      expect(svg!).toContain('<svg ');
      expect(svg!).toContain('--bg:var(--bg-elev)');
      expect(svg!).not.toContain('fonts.googleapis.com');
    }
    expect(flow).not.toContain('id="arrowhead"');
  });

  test('returns null instead of throwing on empty or unsupported diagrams', async () => {
    expect(await renderMermaid('   ')).toBeNull();
    expect(await renderMermaid('not-a-valid-diagram\n  foo bar')).toBeNull();
  });
});
