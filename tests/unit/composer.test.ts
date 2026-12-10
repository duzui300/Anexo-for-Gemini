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
  it('falls back to writing the editor when execCommand returns true as a no-op', () => {
    renderComposer('<p>//</p>', false);
    const original = document.execCommand;
    document.execCommand = vi.fn(() => true);
    try {
      expect(setComposerText('Review this diff carefully.')).toBe(true);
      expect(getComposerText()).toBe('Review this diff carefully.');
    } finally {
      document.execCommand = original;
    }
  });
});
