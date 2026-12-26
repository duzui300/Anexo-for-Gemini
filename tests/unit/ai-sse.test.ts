import { describe, expect, it } from 'vitest';
import { extractEnhanced } from '../../src/ai/prompts/optimizer';
import { parseFollowups } from '../../src/ai/prompts/followups';
import { extractChatChunk, parseSseJson, SseBufferLimitError, SseDecoder } from '../../src/ai/sse';

const encoder = new TextEncoder();

describe('SseDecoder', () => {
  it('reassembles frames split across chunks', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: {"a":'))).toEqual([]);
    expect(decoder.push(encoder.encode('1}\n\n'))).toEqual(['{"a":1}']);
  });

  it('handles CRLF and multiple data lines', () => {
    const decoder = new SseDecoder();
    const events = decoder.push(encoder.encode('data: line one\r\ndata: line two\r\n\r\n'));
    expect(events).toEqual(['line one\nline two']);
  });

  it('handles CRLF split across chunk boundaries without prematurely ending an event', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: line one\r'))).toEqual([]);
    expect(decoder.push(encoder.encode('\ndata: line two\r\n\r\n'))).toEqual([
      'line one\nline two',
    ]);
  });

  it('handles LF-LF delimiters split across chunk boundaries', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: first\n'))).toEqual([]);
    expect(decoder.push(encoder.encode('\ndata: second\n'))).toEqual(['first']);
    expect(decoder.push(encoder.encode('\n'))).toEqual(['second']);
  });

  it('handles CRLF-CRLF delimiters split across single-byte and empty chunks', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: one\r'))).toEqual([]);
    expect(decoder.push(new Uint8Array())).toEqual([]);
    expect(decoder.push(encoder.encode('\n'))).toEqual([]);
    expect(decoder.push(encoder.encode('\r'))).toEqual([]);
    expect(decoder.push(encoder.encode('\n'))).toEqual(['one']);
  });

  it('handles standalone CR line endings split across chunks', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: one\r'))).toEqual([]);
    expect(decoder.push(encoder.encode('data: two\r\r'))).toEqual([]);
    expect(decoder.flush()).toEqual(['one\ntwo']);
  });

  it('flushes a final frame without a trailing blank line', () => {
    const decoder = new SseDecoder();
    decoder.push(encoder.encode('data: last'));
    expect(decoder.flush()).toEqual(['last']);
  });

  it('preserves the [DONE] marker', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(encoder.encode('data: [DONE]\n\n'))).toEqual(['[DONE]']);
  });

  it('throws SseBufferLimitError when an undelimited frame exceeds maxBufferChars', () => {
    const decoder = new SseDecoder({ maxBufferChars: 32 });
    expect(decoder.push(encoder.encode('data: ' + 'a'.repeat(20)))).toEqual([]);
    expect(() => decoder.push(encoder.encode('b'.repeat(10)))).toThrow(SseBufferLimitError);
  });

  it('throws SseBufferLimitError when a single delimited frame exceeds maxBufferChars', () => {
    const decoder = new SseDecoder({ maxBufferChars: 16 });
    expect(() => decoder.push(encoder.encode('data: ' + 'x'.repeat(20) + '\n\n'))).toThrow(
      SseBufferLimitError,
    );
  });

  it('allows multiple small frames in one chunk whose combined size exceeds maxBufferChars', () => {
    const decoder = new SseDecoder({ maxBufferChars: 16 });
    const events = decoder.push(encoder.encode('data: 1111\n\ndata: 2222\n\ndata: 3333\n\n'));
    expect(events).toEqual(['1111', '2222', '3333']);
  });

  it('rejects non-positive maxBufferChars', () => {
    expect(() => new SseDecoder({ maxBufferChars: 0 })).toThrow(RangeError);
    expect(() => new SseDecoder({ maxBufferChars: -5 })).toThrow(RangeError);
  });
});

describe('extractChatChunk', () => {
  it('reads string deltas and usage', () => {
    expect(
      extractChatChunk({
        choices: [{ delta: { content: 'hello' }, finish_reason: null }],
        usage: { total_tokens: 3 },
      }),
    ).toEqual({ text: 'hello', usage: { total_tokens: 3 }, done: false });
  });

  it('reads content-block arrays and finish reasons', () => {
    expect(
      extractChatChunk({
        choices: [
          {
            delta: { content: [{ type: 'text', text: 'a' }, { text: 'b' }] },
            finish_reason: 'stop',
          },
        ],
      }),
    ).toEqual({ text: 'ab', usage: null, done: true });
  });

  it('reads non-streaming message content', () => {
    expect(extractChatChunk({ choices: [{ message: { content: 'full' } }] }).text).toBe('full');
  });

  it('does not treat an empty-string finish_reason as stream completion', () => {
    expect(
      extractChatChunk({
        choices: [{ delta: { content: 'hi' }, finish_reason: '' }],
      }),
    ).toEqual({ text: 'hi', usage: null, done: false });
  });

  it('ignores malformed SSE data', () => {
    expect(parseSseJson('{oops')).toBeNull();
    expect(parseSseJson('[DONE]')).toBeNull();
  });
});

describe('prompt helpers', () => {
  it('extracts the enhanced block without stripping trailing code fences from prose', () => {
    expect(extractEnhanced('<enhanced>Better prompt</enhanced>')).toBe('Better prompt');
    expect(extractEnhanced('plain')).toBe('plain');
    expect(extractEnhanced('<enhanced>```md\nWrapped prompt\n```</enhanced>')).toBe(
      'Wrapped prompt',
    );
    expect(extractEnhanced('<enhanced>Explain:\n```ts\nconst x = 1;\n```</enhanced>')).toBe(
      'Explain:\n```ts\nconst x = 1;\n```',
    );
  });

  it('parses follow-up JSON', () => {
    expect(parseFollowups('{"items":["a","b","c","d"]}')).toEqual(['a', 'b', 'c']);
    expect(parseFollowups('not json')).toEqual([]);
  });
});
