import { afterEach, describe, expect, it } from 'vitest';
import { getComposerText } from '../../src/gemini/composer';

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
