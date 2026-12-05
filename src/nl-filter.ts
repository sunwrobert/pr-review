import { invoke } from '@tauri-apps/api/core';
import { GROUPING_MODEL } from './file-grouping-ai';

export interface TranslatedFilter {
  query: string;
  explanation: string;
}

interface ChatResponse {
  choices?: { message?: { content?: string | null } }[];
  error?: { message?: string };
}

const NL_FILTER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['query', 'explanation'],
  properties: {
    query: { type: 'string', description: 'Translated PR filter query using the supported syntax, or empty string if the request is purely conceptual.' },
    explanation: { type: 'string', description: 'Short 3-8 word summary of how the query was interpreted.' },
  },
} as const;

const NL_FILTER_SYSTEM_PROMPT = `Translate a developer's natural-language pull request filter into our exact deterministic filter syntax.
Supported syntax:
- Plain words (ANDed by whitespace; short tokens <= 4 chars match at word starts)
- Quoted exact phrases: "merge queue"
- Disjunction: term1 OR term2 (uppercase OR only)
- Negation: -word, -is:draft, -repo:foo
- Qualifiers:
  repo:<name>  author:<login>  branch:<text>  base:<text>  file:<path>
  is:ready | is:unready | is:draft | is:open | is:conflict | is:failing | is:pending | is:green | is:approved | is:unapproved | is:changes | is:blocked | is:queued | is:stacked | is:small
  has:threads | has:conflicts | has:queue | has:stack
  lines:<N | lines:>N | files:<N | files:>N | age:<24h | age:<2d | age:>7d

Rules:
- Preserve exact intent tightly. Never invent extra broad keywords that would pull in unrelated PRs.
- Use qualifiers whenever the user mentions status, size, recency, repo, author, or negation (e.g. "ready ori prs from today" -> "repo:ori is:ready age:<24h").
- If the user's request is a purely conceptual topic that cannot be expressed cleanly with qualifiers or obvious keywords, return query: "" so a semantic scorer can handle it.`;

const CACHE_LIMIT = 40;
const cache = new Map<string, TranslatedFilter>();

export function buildNlFilterRequest(rawQuery: string, repos: readonly string[]): string {
  const repoHint = repos.length > 0 ? `Available repos: ${repos.join(', ')}\n` : '';
  return JSON.stringify({
    model: GROUPING_MODEL,
    temperature: 0,
    messages: [
      { role: 'system', content: NL_FILTER_SYSTEM_PROMPT },
      { role: 'user', content: `${repoHint}User search: ${rawQuery}` },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'nl_filter', strict: true, schema: NL_FILTER_SCHEMA } },
  });
}

export function parseNlFilterResponse(raw: string): TranslatedFilter {
  const response = JSON.parse(raw) as ChatResponse;
  const content = response.choices?.[0]?.message?.content;
  if (content == null || content === '') throw new Error(response.error?.message ?? 'empty filter translation');
  const parsed = JSON.parse(content) as { query?: unknown; explanation?: unknown };
  return {
    query: typeof parsed.query === 'string' ? parsed.query.trim() : '',
    explanation: typeof parsed.explanation === 'string' ? parsed.explanation.trim() : '',
  };
}

/** One fast chat-LLM call to translate natural-language filter intent (e.g. "ready ori prs from today") into exact deterministic qualifiers. */
export async function translateNaturalFilter(rawQuery: string, repos: readonly string[]): Promise<TranslatedFilter> {
  const key = `${rawQuery.toLowerCase()}::${repos.join(',')}`;
  const cached = cache.get(key);
  if (cached != null) return cached;
  const result = parseNlFilterResponse(await invoke<string>('group_files', { request: buildNlFilterRequest(rawQuery, repos) }));
  cache.set(key, result);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
  return result;
}
