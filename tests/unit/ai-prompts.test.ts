import { describe, expect, it } from 'vitest';
import { buildPrompt, parseFollowups } from '@/ai/prompts';

describe('buildPrompt', () => {
  it('builds follow-up prompts with enough room for JSON', () => {
    const prompt = buildPrompt({ kind: 'followups', context: 'User: hi\nAssistant: hello' });
    expect(prompt.messages[0]?.role).toBe('system');
    expect(prompt.messages[0]?.content).toContain('exactly three');
    expect(prompt.maxTokens).toBeGreaterThanOrEqual(600);
  });

  it('builds optimizer prompts without answering the request', () => {
    const prompt = buildPrompt({ kind: 'optimizer', input: 'write a haiku', context: [] });
    expect(prompt.messages[0]?.content).toContain('<enhanced>');
    expect(prompt.maxTokens).toBe(2048);
  });

  it('keeps the newest optimizer context when the budget is tight', () => {
    const prompt = buildPrompt({
      kind: 'optimizer',
      input: 'Continue',
      context: [
        { role: 'user', content: marked('OLDEST', 2_100) },
        { role: 'assistant', content: marked('MIDDLE', 2_100) },
        { role: 'user', content: marked('NEWEST', 2_100) },
      ],
    });
    const content = prompt.messages[1]?.content ?? '';
    expect(content).toContain('NEWEST-');
    expect(content).not.toContain('OLDEST-');
  });

  it('keeps the most recent side chat history in order and clips an oversized latest turn', () => {
    const prompt = buildPrompt({
      kind: 'sideChat',
      question: 'Why?',
      selection: '',
      context: '',
      history: [
        { role: 'user', content: marked('OLDEST', 5_200) },
        { role: 'assistant', content: marked('MIDDLE', 5_200) },
        { role: 'user', content: marked('NEWEST', 5_200) },
      ],
    });
    const history = prompt.messages.slice(1, -1);
    expect(history.map((message) => message.content.slice(0, 7))).toEqual([
      'MIDDLE-',
      'NEWEST-',
    ]);

    const oversized = buildPrompt({
      kind: 'sideChat',
      question: 'Why?',
      selection: '',
      context: '',
      history: [{ role: 'assistant', content: `BIG-${'y'.repeat(12_500)}-TAIL` }],
    });
    const clipped = oversized.messages.slice(1, -1);
    expect(clipped).toHaveLength(1);
    expect(clipped[0]?.content).toHaveLength(12_000);
    expect(clipped[0]?.content).toContain('-TAIL');
  });

  it('keeps the newest Session Copilot history when the budget is tight', () => {
    const prompt = buildPrompt({
      kind: 'sessionAgent',
      instruction: 'Organize',
      snapshot: {
        folders: [],
        conversations: [],
        activeConversationId: null,
        totalLoaded: 0,
      },
      history: [
        { role: 'user', content: marked('OLDEST', 4_200) },
        { role: 'assistant', content: marked('MIDDLE', 4_200) },
        { role: 'user', content: marked('NEWEST', 4_200) },
      ],
    });
    const history = prompt.messages.slice(1, -1);
    expect(history.map((message) => message.content.slice(0, 7))).toEqual([
      'MIDDLE-',
      'NEWEST-',
    ]);
  });
});

function marked(label: string, length: number): string {
  const prefix = `${label}-`;
  return `${prefix}${'x'.repeat(length - prefix.length)}`;
}

describe('parseFollowups', () => {
  it('parses a JSON object with items', () => {
    expect(parseFollowups('{"items":["A","B","C"]}')).toEqual(['A', 'B', 'C']);
  });

  it('handles fenced JSON and whitespace', () => {
    expect(parseFollowups('```json\n{"items":[" A ","B"]}\n```')).toEqual(['A', 'B']);
  });

  it('returns an empty list for malformed output', () => {
    expect(parseFollowups('no json here')).toEqual([]);
    expect(parseFollowups('{"items":"nope"}')).toEqual([]);
  });
});
