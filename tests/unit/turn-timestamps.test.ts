import { beforeEach, describe, expect, it } from 'vitest';
import {
  TURN_TIME_SELECTOR,
  applyTurnTimestamps,
  formatTurnTime,
  removeTurnTimestamps,
} from '@/chatgpt/turn-timestamps';
import type { ConversationMessage } from '@/types/chatgpt';

const formatter = (createTime: number) => ({
  text: new Date(createTime).toISOString().slice(11, 16),
  title: new Date(createTime).toISOString(),
  dateTime: new Date(createTime).toISOString(),
});

function message(id: string, createTime: number | null, role: ConversationMessage['role']) {
  return { id, role, text: id, createTime };
}

function renderTurns(): void {
  document.body.innerHTML = `
    <article data-testid="conversation-turn-1">
      <div data-message-author-role="user" data-message-id="m1">first</div>
    </article>
    <article data-testid="conversation-turn-2">
      <div data-message-author-role="assistant" data-message-id="m2">second</div>
    </article>
  `;
}

function times(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(TURN_TIME_SELECTOR));
}

describe('formatTurnTime', () => {
  it('shows only the time for today and a date for older turns', () => {
    const createTime = new Date(2026, 7, 2, 14, 5).getTime();
    const today = new Date(2026, 7, 2, 18, 0).getTime();
    const older = new Date(2026, 7, 3, 9, 0).getTime();

    expect(formatTurnTime(createTime, today, 'en-US').text).toBe('14:05');
    expect(formatTurnTime(createTime, older, 'en-US').text).toBe('Aug 2, 14:05');
    expect(formatTurnTime(createTime, today, 'en-US').dateTime).toBe(
      new Date(createTime).toISOString(),
    );
  });
});

describe('applyTurnTimestamps', () => {
  beforeEach(() => {
    removeTurnTimestamps(document);
    renderTurns();
  });

  it('adds one timestamp per rendered turn with a known time', () => {
    applyTurnTimestamps(
      document,
      [message('m1', Date.UTC(2026, 7, 2, 14, 5), 'user'), message('m2', null, 'assistant')],
      formatter,
    );

    const nodes = times();
    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.closest('article')?.getAttribute('data-testid')).toBe('conversation-turn-1');
    expect(nodes[0]?.getAttribute('data-ax-role')).toBe('user');
    expect(nodes[0]?.shadowRoot?.querySelector('time')?.textContent).toBe('14:05');
  });

  it('is idempotent across repeated passes', () => {
    const messages = [
      message('m1', 1_700_000_000_000, 'user'),
      message('m2', 1_700_000_060_000, 'assistant'),
    ];

    applyTurnTimestamps(document, messages, formatter);
    applyTurnTimestamps(document, messages, formatter);

    expect(times()).toHaveLength(2);
  });

  it('removes stale timestamps when a message disappears', () => {
    applyTurnTimestamps(
      document,
      [message('m1', 1_700_000_000_000, 'user'), message('m2', 1_700_000_060_000, 'assistant')],
      formatter,
    );
    applyTurnTimestamps(document, [message('m1', 1_700_000_000_000, 'user')], formatter);

    expect(times()).toHaveLength(1);
    expect(times()[0]?.getAttribute('data-ax-for')).toBe('m1');
  });

  it('falls back to the rendered turn order when an id is missing', () => {
    applyTurnTimestamps(
      document,
      [
        message('', Date.UTC(2026, 7, 2, 14, 5), 'user'),
        message('', Date.UTC(2026, 7, 2, 14, 6), 'assistant'),
      ],
      formatter,
    );

    const nodes = times();
    expect(nodes).toHaveLength(2);
    expect(nodes[1]?.closest('article')?.getAttribute('data-testid')).toBe('conversation-turn-2');
  });

  it('clears every timestamp on demand', () => {
    applyTurnTimestamps(document, [message('m1', 1_700_000_000_000, 'user')], formatter);
    removeTurnTimestamps(document);

    expect(times()).toHaveLength(0);
  });
});
