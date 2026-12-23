import { describe, expect, it } from 'vitest';
import {
  hasPromptVariables,
  parsePromptVariables,
  substitutePromptVariables,
} from '../../src/domain/prompt-variables';

describe('parsePromptVariables', () => {
  it('returns an empty list for prompts without placeholders', () => {
    expect(parsePromptVariables('Summarize this conversation.')).toEqual([]);
    expect(hasPromptVariables('Summarize this conversation.')).toBe(false);
  });

  it('parses unique variables in first-appearance order', () => {
    const vars = parsePromptVariables(
      'Review {{language}} code for {{topic}}. Explain {{language}} idioms clearly.',
    );
    expect(vars).toEqual([
      { name: 'language', defaultValue: '' },
      { name: 'topic', defaultValue: '' },
    ]);
    expect(hasPromptVariables('Review {{language}}')).toBe(true);
  });

  it('supports optional defaults including whitespace and colons', () => {
    const vars = parsePromptVariables(
      'Use {{ tone : concise }} style for {{url:https://example.com}} and {{tone}} again.',
    );
    expect(vars).toEqual([
      { name: 'tone', defaultValue: 'concise' },
      { name: 'url', defaultValue: 'https://example.com' },
    ]);
  });

  it('adopts a later non-empty default when the first occurrence had none', () => {
    const vars = parsePromptVariables('Write {{tone}} notes. Keep them {{tone:brief}}.');
    expect(vars).toEqual([{ name: 'tone', defaultValue: 'brief' }]);
  });

  it('ignores empty placeholder names', () => {
    expect(parsePromptVariables('Hello {{}} and {{   }} and {{:default}}')).toEqual([]);
  });
});

describe('substitutePromptVariables', () => {
  it('replaces all occurrences of every variable', () => {
    const result = substitutePromptVariables(
      'Compare {{topic}} in {{language}} with another {{topic}} example.',
      { topic: 'streams', language: 'TypeScript' },
    );
    expect(result).toBe('Compare streams in TypeScript with another streams example.');
  });

  it('uses defaults when values are omitted and overrides them when provided', () => {
    const template = 'Keep the answer {{tone:concise}} for {{audience:engineers}}.';
    expect(substitutePromptVariables(template, {})).toBe('Keep the answer concise for engineers.');
    expect(substitutePromptVariables(template, { tone: 'detailed' })).toBe(
      'Keep the answer detailed for engineers.',
    );
  });

  it('applies declared defaults to subsequent bare occurrences of the same variable', () => {
    const template = 'Use {{tone:concise}} phrasing. Repeat in a {{tone}} summary.';
    expect(substitutePromptVariables(template, {})).toBe(
      'Use concise phrasing. Repeat in a concise summary.',
    );
  });
});
