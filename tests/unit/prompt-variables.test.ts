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
    expect(
      parsePromptVariables('Hello {{}} and {{   }} and {{:default}} and {{  :default}}'),
    ).toEqual([]);
  });

  it('handles whitespace-padded names and nested braces', () => {
    expect(parsePromptVariables('  {{   topic   }} and {{{name:Ada}}}  ')).toEqual([
      { name: 'topic', defaultValue: '' },
      { name: 'name', defaultValue: 'Ada' },
    ]);
  });

  it('parses valid tokens adjacent to unclosed {{ sequences', () => {
    const template = `{{   {{topic}} and {{unclosed ${' '.repeat(100)}{{tone:concise}}`;
    expect(parsePromptVariables(template)).toEqual([
      { name: 'topic', defaultValue: '' },
      { name: 'tone', defaultValue: 'concise' },
    ]);
    expect(hasPromptVariables(template)).toBe(true);
  });

  it('completes quickly with no matches on 20,000-character unclosed {{ inputs', () => {
    const unclosedSpaces = `{{${' '.repeat(19_998)}`;
    const unclosedWithColon = `{{${' '.repeat(9_998)}:${' '.repeat(9_999)}`;

    const start = performance.now();
    expect(parsePromptVariables(unclosedSpaces)).toEqual([]);
    expect(hasPromptVariables(unclosedSpaces)).toBe(false);
    expect(substitutePromptVariables(unclosedSpaces, { foo: 'bar' })).toBe(unclosedSpaces);

    expect(parsePromptVariables(unclosedWithColon)).toEqual([]);
    expect(hasPromptVariables(unclosedWithColon)).toBe(false);
    expect(substitutePromptVariables(unclosedWithColon, { foo: 'bar' })).toBe(unclosedWithColon);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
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

  it('preserves empty-name placeholders and handles padded names adjacent to unclosed {{', () => {
    const template = '{{  :default}} and {{   }} and {{  {{  topic  :  streams  }} and {{{name}}}';
    expect(substitutePromptVariables(template, { name: 'Ada' })).toBe(
      '{{  :default}} and {{   }} and {{  streams and {Ada}',
    );
  });
});
