import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import type { PullRequest } from './github';
import { applyPastedOrder, parsePastedOrder, parsePullReference, selectPasteSource } from './pasted-order';

const SAMPLE = `Merge Now (33)
All approved, clean, required checks green, no open threads.
Backend and infrastructure
- 11 ★ #47629 fix(embeddings): attribute provider token-limit refusals
- 9 ★ #47793 fix: attribute an oversized hydrated image body
Generated-media stack (the rest of it)
- 10 #46733 feat(video): copy completed outputs — its base #46732 has merged
- 10 #46734 feat(video): stream stored copies — stacked on #46733; merge it right after
Also https://github.com/o/r/pull/48182 and see #47629 again`;

const pull = (number: number): PullRequest => ({ id: `id-${number}`, number }) as unknown as PullRequest;

describe('parsePastedOrder', () => {
  test('reads the first PR number on each line, in order, ignoring later mentions on the same line', () => {
    expect(parsePastedOrder(SAMPLE).numbers).toEqual([47629, 47793, 46733, 46734, 48182]);
  });

  test('remembers the heading each PR sat under', () => {
    const { headings } = parsePastedOrder(SAMPLE);
    expect(headings.get(47629)).toBe('Backend and infrastructure');
    expect(headings.get(46733)).toBe('Generated-media stack (the rest of it)');
  });

  test('takes every PR from a comma list, but only the subject PR from a line that mentions dependencies', () => {
    const text = '- ★ #47878, #47879, #47880, plus #47331 from before.\n- 10 #46734 feat: stream — stacked on #46733; merge it right after';
    expect(parsePastedOrder(text).numbers).toEqual([47878, 47879, 47880, 47331, 46734]);
  });

  test('ignores scores and counts that are not PR references', () => {
    expect(parsePastedOrder('Merge Now (33)\n- 11 ★ #100 a\n- 9 #200 b').numbers).toEqual([100, 200]);
  });
});

describe('applyPastedOrder', () => {
  test('shows only the pasted PRs, in pasted order', () => {
    const pulls = [1, 2, 3, 4, 5].map(pull);
    expect(applyPastedOrder(pulls, { numbers: [4, 9, 2], headings: new Map() }).map((item) => item.number)).toEqual([4, 2]);
  });

  test('property: output is exactly the pasted PRs that are present, in pasted order', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { maxLength: 40 }), fc.uniqueArray(fc.integer({ min: 1, max: 80 }), { maxLength: 30 }), (present, pasted) => {
        const pulls = present.map(pull);
        const result = applyPastedOrder(pulls, { numbers: pasted, headings: new Map() }).map((item) => item.number);
        expect(result).toEqual(pasted.filter((number) => present.includes(number)));
      }),
      { numRuns: 1_000 },
    );
  });
});

describe('repo-qualified references', () => {
  test('reads repo#123 and owner/repo#123 lines, keeping the label after the dash out of headings', () => {
    const text = 'openrouter-web#52060 — tooling-scripts\nopenrouter-web#52063 — mc-support\nOpenRouterTeam/openrouter-web#52080 — workflow\n- see acme/web#7';
    expect(parsePastedOrder(text).numbers).toEqual([52060, 52063, 52080, 7]);
  });

  test('still ignores anchors and fragments that are not PR references', () => {
    expect(parsePastedOrder('docs/page.md#section-2\nhttps://x.dev/#12\n#300 real\n#301 real').numbers).toEqual([300, 301]);
  });
});

describe('parsePullReference', () => {
  test('reads owner and repo from a pull URL', () => {
    expect(parsePullReference('https://github.com/OpenRouterTeam/openrouter-web/pull/53207', undefined)).toEqual({ repo: 'OpenRouterTeam/openrouter-web', number: 53207 });
  });

  test('a bare #123 uses the fallback repo', () => {
    expect(parsePullReference('#42', 'o/r')).toEqual({ repo: 'o/r', number: 42 });
    expect(parsePullReference('#42', undefined)).toBeNull();
  });

  test('owner/repo#123 names its own repo', () => {
    expect(parsePullReference('see o/other#7', 'o/r')).toEqual({ repo: 'o/other', number: 7 });
  });

  test('text without a PR is null', () => {
    expect(parsePullReference('hello world', 'o/r')).toBeNull();
  });

  test('prefers explicit /pull/ URLs over inline #mentions on the same line, strips markdown heading hashes, and handles rich-text HTML links', () => {
    const pasted = `# StyleX queue order (34 PRs, squash)

1. fix(web): restore startups warning colors: https://github.com/OpenRouterTeam/openrouter-web/pull/81631
2. fix(presets): restore balanced detail headings: https://github.com/OpenRouterTeam/openrouter-web/pull/81782

## Left out

- Color token check: conflicts once #81631 is squashed, so it needs an update after that lands. https://github.com/OpenRouterTeam/openrouter-web/pull/81756`;
    const order = parsePastedOrder(pasted);
    expect(order.numbers).toEqual([81631, 81782, 81756]);
    expect(order.headings.get(81631)).toBe('StyleX queue order (34 PRs, squash)');
    expect(order.headings.get(81756)).toBe('Left out');

    const html = '<h2>Wave 1</h2><ul><li><a href="https://github.com/OpenRouterTeam/openrouter-web/pull/81631">fix colors</a></li><li><a href="https://github.com/OpenRouterTeam/openrouter-web/pull/81782">fix headings</a></li></ul>';
    const fromHtml = parsePastedOrder(selectPasteSource('Wave 1\nfix colors\nfix headings', html));
    expect(fromHtml.numbers).toEqual([81631, 81782]);
    expect(fromHtml.headings.get(81631)).toBe('Wave 1');
  });
});
