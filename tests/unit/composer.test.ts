import { afterEach, describe, expect, it, vi } from 'vitest';
import { getComposerText, setComposerText } from '../../src/gemini/composer';

function renderComposer(content: string, blank: boolean): void {
  document.body.innerHTML = `
    <rich-textarea>
      <div class="ql-editor${blank ? ' ql-blank' : ''}" contenteditable="true" role="textbox">${content}</div>
    </rich-textarea>
  `;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('getComposerText', () => {
  it('reads text when Quill leaves ql-blank stale after a programmatic fill', () => {
    renderComposer('<p>//</p>', true);
    expect(getComposerText()).toBe('//');
  });

  it('treats an empty Quill paragraph as empty', () => {
    renderComposer('<p><br></p>', true);
    expect(getComposerText()).toBe('');
  });

  it('ignores zero-width filler', () => {
    renderComposer('<p>\u200b</p>', false);
    expect(getComposerText()).toBe('');
  });

  it('keeps meaningful surrounding text while trimming only for emptiness', () => {
    renderComposer('<p>  hello  </p>', false);
    expect(getComposerText()).toContain('hello');
  });
});

describe('setComposerText', () => {
  it('dispatches selectionchange before a single insertText without double-pasting async editors', () => {
    renderComposer('<p>//</p>', false);
    const composer = document.querySelector<HTMLElement>('.ql-editor')!;
    const events: string[] = [];
    const onSelectionChange = () => events.push('selectionchange');
    const onPaste = () => events.push('paste');
    document.addEventListener('selectionchange', onSelectionChange);
    composer.addEventListener('paste', onPaste);

    const original = document.execCommand;
    document.execCommand = vi.fn((cmd: string) => {
      events.push(`exec:${cmd}`);
      // Simulate an async editor (e.g. Lexical) that commits DOM after this tick.
      return true;
    });
    try {
      expect(setComposerText('@Desktop Commander @pstack')).toBe(true);
      expect(events).toEqual(['selectionchange', 'exec:insertText']);
    } finally {
      document.execCommand = original;
      document.removeEventListener('selectionchange', onSelectionChange);
      composer.removeEventListener('paste', onPaste);
    }
  });

  it('falls back to writing the editor when execCommand returns false', () => {
    renderComposer('<p>//</p>', false);
    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(setComposerText('Review this diff carefully.')).toBe(true);
      expect(getComposerText()).toBe('Review this diff carefully.');
    } finally {
      document.execCommand = original;
    }
  });
});
