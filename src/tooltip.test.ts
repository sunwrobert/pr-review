import { describe, expect, test } from 'bun:test';
import { renderTooltipLabel } from './tooltip';

describe('renderTooltipLabel', () => {
  test('renders key combos cleanly including named keys like Esc', () => {
    expect(renderTooltipLabel('Close  Esc / Q')).toBe('<span class="tip-text">Close</span><span class="tip-keys"><kbd>Esc</kbd><span class="tip-or">/</span><kbd>Q</kbd></span>');
    expect(renderTooltipLabel('Clear selection  Esc or ⌫')).toBe('<span class="tip-text">Clear selection</span><span class="tip-keys"><kbd>Esc</kbd><span class="tip-or">/</span><kbd>⌫</kbd></span>');
    expect(renderTooltipLabel('Send to Devin  ⌘↵')).toBe('<span class="tip-text">Send to Devin</span><span class="tip-keys"><kbd>⌘</kbd><kbd>↵</kbd></span>');
  });

  test('does not turn prose tails after double spaces into per-character kbd pills', () => {
    const html = renderTooltipLabel("Send the message above to each picked PR's Devin session  ↵ in the message box, ⌘↵ anywhere");
    expect(html).not.toContain('<kbd>');
    expect(html).toContain('tip-text');
  });
});
