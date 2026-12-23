import type { PullRequest } from './github';

export interface PastedOrder {
  numbers: number[];
  headings: Map<number, string>;
}

/**
 * `/pull/123`, a bare `#123`, or GitHub's short form `repo#123` / `owner/repo#123`.
 * A `#` after a dot, slash or other punctuation (`page.md#2`, `https://x.dev/#12`) is an anchor, not a PR.
 */
const PR_REFERENCE = /(?:\/pull\/|(?:^|[^\w./#-])(?:[\w.-]+\/)?[\w-]*#)(\d{1,7})\b/g;
const PR_URL_REFERENCE = /\/pull\/(\d{1,7})\b/g;
const HEADING = /^(?!\s*[-*•]|\s*\d+[.)]\s)(.{2,80}?)\s*$/;

const DEPENDENCY_WORDS = /\b(?:stacked on|base(?: for)?|depends on|after|blocked by|its base|see)\b/i;

/** A line that enumerates several PRs ("#1, #2, #3 plus #4") rather than naming one PR and mentioning others. */
function isPrList(line: string): boolean {
  const refs = [...line.matchAll(PR_REFERENCE)];
  if (refs.length < 2) return false;
  const between = line.slice(refs[0]?.index ?? 0, (refs.at(-1)?.index ?? 0) + 1);
  return !DEPENDENCY_WORDS.test(between) && /^[\s#\d,;/&+]*(?:(?:and|plus|or)\s+#\d+[\s,;]*)*/i.test(between.replace(/\b(?:and|plus|or)\b/gi, ','));
}

/** Converts pasted HTML (e.g. rendered links copied from Slack/Notion/chat) into line-oriented text preserving headings and `/pull/` URLs. */
export function extractTextFromHtml(html: string): string {
  return html
    .replace(/<a\b[^>]*?\bhref=["'](https?:\/\/[^"']*\/pull\/\d+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 $1')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n');
}

/** Picks the best clipboard payload for PR extraction: plain text normally, or HTML when links only exist in `<a href>` tags. */
export function selectPasteSource(plain: string, html?: string): string {
  const trimmedPlain = plain.trim();
  if (trimmedPlain.startsWith('<') && trimmedPlain.includes('/pull/')) return extractTextFromHtml(trimmedPlain);
  if (parsePastedOrder(plain).numbers.length > 0) return plain;
  if (html != null && html.includes('/pull/')) return extractTextFromHtml(html);
  return plain;
}

/** Pulls PR numbers out of free-form text in the order they first appear, remembering the nearest heading above each. */
export function parsePastedOrder(text: string): PastedOrder {
  const normalized = text.trimStart().startsWith('<') && text.includes('/pull/') ? extractTextFromHtml(text) : text;
  const numbers: number[] = [];
  const seen = new Set<number>();
  const headings = new Map<number, string>();
  let heading = '';
  for (const line of normalized.split(/\r?\n/)) {
    const matches = [...line.matchAll(PR_REFERENCE)].map((match) => Number(match[1]));
    if (matches.length === 0) {
      const candidate = HEADING.exec(line.trim())?.[1];
      if (candidate != null && candidate !== '') heading = candidate.replace(/^#+\s*/, '').replace(/[:：]\s*$/, '');
      continue;
    }
    // When a bullet mentions an inline `#123` dependency AND ends with a `/pull/456` URL, prefer the explicit `/pull/` URL.
    const urlMatches = [...line.matchAll(PR_URL_REFERENCE)].map((match) => Number(match[1]));
    const listed = isPrList(line) ? matches : [urlMatches[0] ?? (matches[0] as number)];
    for (const number of listed) {
      if (seen.has(number)) continue;
      seen.add(number);
      numbers.push(number);
      if (heading !== '') headings.set(number, heading);
    }
  }
  return { numbers, headings };
}

/** Only the pasted PRs, in pasted order; everything else is hidden until the order is cleared. */
export function applyPastedOrder(pulls: readonly PullRequest[], order: PastedOrder): PullRequest[] {
  const rank = new Map(order.numbers.map((number, index) => [number, index]));
  return pulls.filter((pull) => rank.has(pull.number)).sort((left, right) => (rank.get(left.number) ?? 0) - (rank.get(right.number) ?? 0));
}

const PULL_URL = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})\b/;
const SHORT_REFERENCE = /(?:^|[^\w./#-])(?:([\w.-]+\/[\w.-]+))?#(\d{1,7})\b/;

/** The one PR a paste names: a `/pull/` URL, `owner/repo#123`, or `#123` in `fallbackRepo`. */
export function parsePullReference(text: string, fallbackRepo: string | undefined): { repo: string; number: number } | null {
  const url = PULL_URL.exec(text);
  if (url != null) return { repo: url[1]!, number: Number(url[2]) };
  const short = SHORT_REFERENCE.exec(text);
  const repo = short?.[1] ?? fallbackRepo;
  return short == null || repo == null ? null : { repo, number: Number(short[2]) };
}
