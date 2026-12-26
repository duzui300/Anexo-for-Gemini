export const SSE_DONE = '[DONE]';
export const DEFAULT_MAX_SSE_BUFFER_CHARS = 256 * 1024;

export interface SseDecoderOptions {
  maxBufferChars?: number;
}

export class SseBufferLimitError extends Error {
  constructor(maxBufferChars: number) {
    super(`The provider SSE frame exceeded the ${maxBufferChars}-character buffer limit.`);
    this.name = 'SseBufferLimitError';
  }
}

function extractEventData(part: string): string {
  return part
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
}

/**
 * Incremental SSE frame decoder. Handles UTF-8 across chunk boundaries, CRLF,
 * multi-line data fields, bounded frame buffering, and frames without a
 * trailing blank line at EOF.
 */
export class SseDecoder {
  private buffer = '';
  private pendingCarriageReturn = false;
  private scanOffset = 0;
  private readonly maxBufferChars: number;
  private readonly decoder = new TextDecoder();

  constructor(options?: SseDecoderOptions) {
    const maxBufferChars = options?.maxBufferChars ?? DEFAULT_MAX_SSE_BUFFER_CHARS;
    if (!Number.isFinite(maxBufferChars) || maxBufferChars <= 0) {
      throw new RangeError('maxBufferChars must be a positive finite number.');
    }
    this.maxBufferChars = maxBufferChars;
  }

  push(chunk: Uint8Array): string[] {
    const decoded = this.decoder.decode(chunk, { stream: true });
    const normalized = this.normalizeChunk(decoded, false);
    if (normalized.length === 0) {
      this.assertBufferLimit();
      return [];
    }
    this.buffer += normalized;
    return this.drain(false);
  }

  flush(): string[] {
    const decoded = this.decoder.decode();
    const normalized = this.normalizeChunk(decoded, true);
    if (normalized.length > 0) {
      this.buffer += normalized;
    }
    return this.drain(true);
  }

  private normalizeChunk(decoded: string, final: boolean): string {
    if (!final && decoded.length === 0) {
      return '';
    }

    let prefix = '';
    let body = decoded;

    if (this.pendingCarriageReturn) {
      this.pendingCarriageReturn = false;
      if (body.startsWith('\n')) {
        body = body.slice(1);
      }
      prefix = '\n';
    }

    if (!final && body.endsWith('\r')) {
      body = body.slice(0, -1);
      this.pendingCarriageReturn = true;
    }

    const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return prefix + normalized;
  }

  private resetBuffer(): void {
    this.buffer = '';
    this.pendingCarriageReturn = false;
    this.scanOffset = 0;
  }

  private assertBufferLimit(): void {
    const bufferedLength = this.buffer.length + (this.pendingCarriageReturn ? 1 : 0);
    if (bufferedLength > this.maxBufferChars) {
      this.resetBuffer();
      throw new SseBufferLimitError(this.maxBufferChars);
    }
  }

  private drain(final: boolean): string[] {
    const events: string[] = [];
    let frameStart = 0;
    let searchFrom = this.scanOffset;

    while (searchFrom < this.buffer.length) {
      const delimiterIndex = this.buffer.indexOf('\n\n', searchFrom);
      if (delimiterIndex === -1) break;

      if (delimiterIndex - frameStart > this.maxBufferChars) {
        this.resetBuffer();
        throw new SseBufferLimitError(this.maxBufferChars);
      }

      const data = extractEventData(this.buffer.slice(frameStart, delimiterIndex));
      if (data.length > 0) events.push(data);

      frameStart = delimiterIndex + 2;
      searchFrom = frameStart;
    }

    if (frameStart > 0) {
      this.buffer = this.buffer.slice(frameStart);
    }

    if (final) {
      if (this.buffer.length > this.maxBufferChars) {
        this.resetBuffer();
        throw new SseBufferLimitError(this.maxBufferChars);
      }
      if (this.buffer.length > 0) {
        const data = extractEventData(this.buffer);
        if (data.length > 0) events.push(data);
      }
      this.resetBuffer();
      return events;
    }

    this.scanOffset = Math.max(0, this.buffer.length - 1);
    this.assertBufferLimit();
    return events;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function contentToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';

  return value
    .map((part) => {
      if (typeof part === 'string') return part;
      const record = asRecord(part);
      return typeof record.text === 'string' ? record.text : '';
    })
    .join('');
}

export interface ChatChunk {
  text: string;
  usage: unknown;
  done: boolean;
}

export function extractChatChunk(payload: unknown): ChatChunk {
  const record = asRecord(payload);
  const choices = Array.isArray(record.choices) ? record.choices : [];
  const choice = asRecord(choices[0]);
  const delta = asRecord(choice.delta);
  const message = asRecord(choice.message);

  const text =
    contentToText(delta.content) ||
    contentToText(message.content) ||
    (typeof choice.text === 'string' ? choice.text : '') ||
    (typeof record.output_text === 'string' ? record.output_text : '');

  const finishReason = choice.finish_reason;
  return {
    text,
    usage: record.usage ?? null,
    done: typeof finishReason === 'string' && finishReason.length > 0,
  };
}

export function parseSseJson(data: string): unknown | null {
  if (data === SSE_DONE) return null;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}
