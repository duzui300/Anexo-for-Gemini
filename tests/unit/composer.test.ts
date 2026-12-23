import { afterEach, describe, expect, it, vi } from 'vitest';
import { findSlashTrigger } from '../../src/domain/prompt-trigger';
import {
  detectComposerSlashTrigger,
  getComposerText,
  insertComposerText,
  setComposerText,
} from '../../src/gemini/composer';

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

describe('findSlashTrigger', () => {
  it('matches // at start of input or after whitespace', () => {
    expect(findSlashTrigger('//', 2)).toEqual({ start: 0, end: 2 });
    expect(findSlashTrigger('Review this //', 14)).toEqual({ start: 12, end: 14 });
    expect(findSlashTrigger('Line 1\n//', 9)).toEqual({ start: 7, end: 9 });
    expect(findSlashTrigger('Before // after', 9)).toEqual({ start: 7, end: 9 });
  });

  it('does not match inside URLs or non-whitespace prefixes', () => {
    expect(findSlashTrigger('https://', 8)).toBeNull();
    expect(findSlashTrigger('https://example.com', 19)).toBeNull();
    expect(findSlashTrigger('foo//', 5)).toBeNull();
    expect(findSlashTrigger('///', 3)).toBeNull();
  });
});

describe('detectComposerSlashTrigger and insertComposerText', () => {
  it('detects mid-draft // in contenteditable and replaces only the trigger in one command', () => {
    renderComposer('<p>Review this //</p>', false);
    const span = detectComposerSlashTrigger();
    expect(span).toEqual({ start: 12, end: 14, expectedText: 'Review this //' });

    const calls: Array<{ cmd: string; value?: string; selected: string }> = [];
    const original = document.execCommand;
    document.execCommand = vi.fn((cmd: string, _ui?: boolean, value?: string) => {
      calls.push({
        cmd,
        value,
        selected: window.getSelection()?.toString() ?? '',
      });
      return true;
    });
    try {
      expect(insertComposerText('check edge cases', span)).toBe(true);
      expect(calls).toEqual([{ cmd: 'insertText', value: 'check edge cases', selected: '//' }]);
    } finally {
      document.execCommand = original;
    }
  });

  it('preserves surrounding text when execCommand falls back to direct DOM write', () => {
    renderComposer('<p>Review this //</p>', false);
    const span = detectComposerSlashTrigger();
    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('check edge cases', span)).toBe(true);
      expect(getComposerText()).toBe('Review this check edge cases');
    } finally {
      document.execCommand = original;
    }
  });

  it('falls back safely to full text replacement if the span is no longer valid', () => {
    renderComposer('<p>Draft changed</p>', false);
    const staleSpan = { start: 12, end: 14, expectedText: 'Review this //' };
    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('Fresh prompt', staleSpan)).toBe(true);
      expect(getComposerText()).toBe('Fresh prompt');
    } finally {
      document.execCommand = original;
    }
  });
});
