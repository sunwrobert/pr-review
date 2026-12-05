import { describe, expect, test } from 'bun:test';
import { buildNlFilterRequest, parseNlFilterResponse } from './nl-filter';

describe('nl-filter', () => {
  test('builds a strict JSON-schema request including available repo names', () => {
    const raw = buildNlFilterRequest('ready ori prs from today', ['ori', 'openrouter-web', 'agent-plugins']);
    const parsed = JSON.parse(raw) as { model: string; messages: { role: string; content: string }[]; response_format: { type: string } };
    expect(parsed.response_format.type).toBe('json_schema');
    expect(parsed.messages[1]?.content).toContain('ori, openrouter-web, agent-plugins');
    expect(parsed.messages[1]?.content).toContain('ready ori prs from today');
  });

  test('parses valid structured query translations', () => {
    const response = JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ query: 'repo:ori is:ready age:<24h', explanation: 'Ready PRs in ori updated today' }) } }],
    });
    expect(parseNlFilterResponse(response)).toEqual({
      query: 'repo:ori is:ready age:<24h',
      explanation: 'Ready PRs in ori updated today',
    });
  });
});
