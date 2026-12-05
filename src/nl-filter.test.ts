import { describe, expect, test } from 'bun:test';
import { assembleExtractedFilter, buildClairicFilterRequest, buildClefIntentRequest } from './nl-filter';

describe('Clairic + Clef NL filter translation', () => {
  test('builds strict /api/alpha/extractions and /api/alpha/decisions requests', () => {
    const clairic = JSON.parse(buildClairicFilterRequest('ready ori prs under 200 lines from last 2 days except drafts', ['ori', 'openrouter-web'])) as {
      model: string;
      state: string;
      fields: Record<string, { type: string }>;
    };
    expect(clairic.model).toBe('cloudflare/clairic');
    expect(clairic.fields.repo?.type).toBe('text');
    expect(clairic.fields.max_lines?.type).toBe('number');
    expect(clairic.fields.max_age_hours?.type).toBe('duration');
    expect(clairic.fields.include_keywords?.type).toBe('list');

    const clef = JSON.parse(buildClefIntentRequest('ready ori prs')) as { model: string; questions: Record<string, { type: string }> };
    expect(clef.model).toBe('cloudflare/clef-flash');
    expect(clef.questions.is_ready?.type).toBe('noul');
    expect(clef.questions.not_draft?.type).toBe('noul');
  });

  test('assembles Clairic extracted slots and Clef status intents into exact deterministic qualifiers', () => {
    const result = assembleExtractedFilter(
      {
        answers: {
          repo: { type: 'text', value: 'ori', p_null: 0.01 },
          author: { type: 'text', value: null, p_null: 0.99 },
          max_lines: { type: 'number', value: 200, p_null: 0.02 },
          max_age_hours: { type: 'duration', value: 48, p_null: 0.03 },
          include_keywords: { type: 'list', value: ['notifications', 'ori'] },
          exclude_keywords: { type: 'list', value: ['drafts', 'docs'] },
        },
      },
      {
        answers: {
          is_ready: { type: 'noul', noul: 0.94 },
          not_draft: { type: 'noul', noul: 0.89 },
          is_failing: { type: 'noul', noul: 0.02 },
        },
      },
      ['ori', 'openrouter-web'],
    );
    expect(result.query).toBe('repo:ori is:ready -is:draft lines:<=200 age:<=48h notifications -docs');
  });
});
