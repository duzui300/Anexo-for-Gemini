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

function setCaret(node: Node, offset: number): void {
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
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

describe('non-Quill writeDirectDom and HTMLTextAreaElement composers', () => {
  it('writes directly to a non-Quill Island UI contenteditable composer and dispatches input/change', () => {
    document.body.innerHTML = `
      <div data-testid="composer">
        <div class="island-editor" contenteditable="true" role="textbox"></div>
      </div>
    `;
    const editor = document.querySelector<HTMLElement>('.island-editor')!;
    const events: string[] = [];
    editor.addEventListener('input', (event) => {
      events.push(`input:${(event as InputEvent).inputType}`);
    });
    editor.addEventListener('change', () => events.push('change'));

    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(setComposerText('Island prompt text')).toBe(true);
      expect(getComposerText()).toBe('Island prompt text');
      expect(events).toEqual(['input:insertText', 'change']);

      events.length = 0;
      expect(setComposerText('')).toBe(true);
      expect(getComposerText()).toBe('');
      expect(events).toEqual(['input:deleteContentBackward', 'change']);
    } finally {
      document.execCommand = original;
    }
  });

  it('writes multi-line and empty Quill paragraphs via writeDirectDom and toggles ql-blank', () => {
    renderComposer('<p>Initial</p>', false);
    const editor = document.querySelector<HTMLElement>('.ql-editor')!;
    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(setComposerText('Line one\n\nLine three')).toBe(true);
      expect(editor.querySelectorAll('p')).toHaveLength(3);
      expect(editor.querySelectorAll('p')[1]?.querySelector('br')).not.toBeNull();
      expect(editor.classList.contains('ql-blank')).toBe(false);

      expect(setComposerText('')).toBe(true);
      expect(editor.classList.contains('ql-blank')).toBe(true);
      expect(editor.querySelectorAll('p')).toHaveLength(1);
    } finally {
      document.execCommand = original;
    }
  });

  it('supports reading, detecting // triggers, setting, and splicing in an HTMLTextAreaElement', () => {
    document.body.innerHTML = `
      <textarea contenteditable="true" role="textbox"></textarea>
    `;
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!;
    const events: string[] = [];
    textarea.addEventListener('input', () => events.push('input'));
    textarea.addEventListener('change', () => events.push('change'));

    expect(setComposerText('Draft // suffix')).toBe(true);
    expect(getComposerText()).toBe('Draft // suffix');
    expect(events).toEqual(['input', 'change']);

    textarea.setSelectionRange(8, 8);
    const span = detectComposerSlashTrigger();
    expect(span).toEqual({ start: 6, end: 8, expectedText: 'Draft // suffix' });

    expect(insertComposerText('inserted', span)).toBe(true);
    expect(getComposerText()).toBe('Draft inserted suffix');
    expect(textarea.selectionStart).toBe(14);
    expect(textarea.selectionEnd).toBe(14);
  });

  it('returns safe defaults when no composer is mounted', () => {
    document.body.innerHTML = '';
    expect(getComposerText()).toBe('');
    expect(detectComposerSlashTrigger()).toBeNull();
    expect(setComposerText('hello')).toBe(false);
    expect(insertComposerText('hello', { start: 0, end: 2, expectedText: '//' })).toBe(false);
  });
});

describe('multiline shared DOM text offset model', () => {
  it('detects // on paragraph 2+ with trailing text and replaces only // in one execCommand', () => {
    renderComposer('<p>Line 1</p><p>Before // after</p><p>Line 3</p>', false);
    const paragraphs = document.querySelectorAll('.ql-editor p');
    const p2Text = paragraphs[1]!.firstChild!;
    setCaret(p2Text, 9);

    const span = detectComposerSlashTrigger();
    expect(span).toEqual({
      start: 14,
      end: 16,
      expectedText: 'Line 1\nBefore // after\nLine 3',
    });

    const calls: Array<{ cmd: string; value?: string; selected: string; container: Node | null }> =
      [];
    const original = document.execCommand;
    document.execCommand = vi.fn((cmd: string, _ui?: boolean, value?: string) => {
      const sel = window.getSelection();
      calls.push({
        cmd,
        value,
        selected: sel?.toString() ?? '',
        container: sel?.rangeCount ? sel.getRangeAt(0).startContainer : null,
      });
      return true;
    });
    try {
      expect(insertComposerText('PROMPT', span)).toBe(true);
      expect(calls).toEqual([
        {
          cmd: 'insertText',
          value: 'PROMPT',
          selected: '//',
          container: p2Text,
        },
      ]);
    } finally {
      document.execCommand = original;
    }
  });

  it('splices multiline replacement cleanly via writeDirectDom when execCommand returns false', () => {
    renderComposer('<p>Line 1</p><p>Before // after</p><p>Line 3</p>', false);
    const p2Text = document.querySelectorAll('.ql-editor p')[1]!.firstChild!;
    setCaret(p2Text, 9);

    const span = detectComposerSlashTrigger();
    expect(span).not.toBeNull();

    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('PROMPT', span)).toBe(true);
      expect(getComposerText()).toBe('Line 1\nBefore PROMPT after\nLine 3');
      const paragraphs = Array.from(document.querySelectorAll('.ql-editor p')).map(
        (p) => p.textContent,
      );
      expect(paragraphs).toEqual(['Line 1', 'Before PROMPT after', 'Line 3']);
    } finally {
      document.execCommand = original;
    }
  });

  it('ignores trailing placeholder <br> in empty paragraphs so empty lines round-trip accurately', () => {
    renderComposer('<p>Line 1</p><p><br></p><p>//</p>', false);
    expect(getComposerText()).toBe('Line 1\n\n//');

    const p3Text = document.querySelectorAll('.ql-editor p')[2]!.firstChild!;
    setCaret(p3Text, 2);

    const span = detectComposerSlashTrigger();
    expect(span).toEqual({
      start: 8,
      end: 10,
      expectedText: 'Line 1\n\n//',
    });

    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('Inserted', span)).toBe(true);
      expect(getComposerText()).toBe('Line 1\n\nInserted');
    } finally {
      document.execCommand = original;
    }
  });

  it('supports <div> paragraphs, <li> blocks, and bare text followed by <div>', () => {
    document.body.innerHTML = `
      <div data-testid="composer">
        <div class="island-editor" contenteditable="true" role="textbox"><div>First line</div><div>Prefix // suffix</div></div>
      </div>
    `;
    const divs = document.querySelectorAll('.island-editor > div');
    setCaret(divs[1]!.firstChild!, 9);

    const divSpan = detectComposerSlashTrigger();
    expect(divSpan).toEqual({
      start: 18,
      end: 20,
      expectedText: 'First line\nPrefix // suffix',
    });

    const selectedValues: string[] = [];
    const original = document.execCommand;
    document.execCommand = vi.fn(() => {
      selectedValues.push(window.getSelection()?.toString() ?? '');
      return true;
    });
    try {
      expect(insertComposerText('Body', divSpan)).toBe(true);
      expect(selectedValues).toEqual(['//']);
    } finally {
      document.execCommand = original;
    }

    renderComposer('<ul><li>Item 1</li><li>//</li></ul>', false);
    const li2Text = document.querySelectorAll('.ql-editor li')[1]!.firstChild!;
    setCaret(li2Text, 2);
    expect(detectComposerSlashTrigger()).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Item 1\n//',
    });

    renderComposer('Bare line<div>//</div>', false);
    const nestedDivText = document.querySelector('.ql-editor div')!.firstChild!;
    setCaret(nestedDivText, 2);
    expect(detectComposerSlashTrigger()).toEqual({
      start: 10,
      end: 12,
      expectedText: 'Bare line\n//',
    });
  });

  it('emits newlines for non-placeholder <br> line breaks inside paragraphs', () => {
    renderComposer('<p>Line 1<br>// suffix</p>', false);
    const p = document.querySelector('.ql-editor p')!;
    const afterBrText = p.childNodes[2]!;
    setCaret(afterBrText, 2);

    const span = detectComposerSlashTrigger();
    expect(span).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Line 1\n// suffix',
    });

    const original = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('Hello', span)).toBe(true);
      expect(getComposerText()).toBe('Line 1\nHello suffix');
    } finally {
      document.execCommand = original;
    }
  });

  it('strips zero-width characters across lines while keeping caret and range aligned', () => {
    renderComposer('<p>\u200b<br></p><p>\u200bBefore /\u200b/ after</p>', false);
    expect(getComposerText()).toBe('\nBefore // after');

    const p2Text = document.querySelectorAll('.ql-editor p')[1]!.firstChild!;
    // "\u200bBefore /\u200b/ after": index 11 is immediately after the second '/'
    setCaret(p2Text, 11);

    const span = detectComposerSlashTrigger();
    expect(span).toEqual({
      start: 8,
      end: 10,
      expectedText: '\nBefore // after',
    });

    let selectedRaw = '';
    const original = document.execCommand;
    document.execCommand = vi.fn(() => {
      selectedRaw = window.getSelection()?.toString() ?? '';
      return true;
    });
    try {
      expect(insertComposerText('EXPANDED', span)).toBe(true);
      expect(selectedRaw.replace(/\u200b/g, '')).toBe('//');
    } finally {
      document.execCommand = original;
    }
  });

  it('maps element-node caret positions accurately across paragraphs and inline breaks', () => {
    renderComposer('<p>Line 1</p><p>//</p><p>Line 3</p>', false);
    const paragraphs = document.querySelectorAll('.ql-editor p');
    const p2 = paragraphs[1]!;

    // Caret at start of p2 (before "//") should not trigger
    setCaret(p2, 0);
    expect(detectComposerSlashTrigger()).toBeNull();

    // Caret at end of p2 element (after child text node "//") should trigger
    setCaret(p2, 1);
    expect(detectComposerSlashTrigger()).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Line 1\n//\nLine 3',
    });

    // Caret on p2 right before a <br> following "//"
    renderComposer('<p>Line 1</p><p>//<br>Line 3</p>', false);
    const p2WithBr = document.querySelectorAll('.ql-editor p')[1]!;
    setCaret(p2WithBr, 1);
    expect(detectComposerSlashTrigger()).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Line 1\n//\nLine 3',
    });
  });

  it('ignores https:// URLs on other lines and never corrupts URL slashes during insertion', () => {
    renderComposer('<p>See https://example.com</p><p>Prompt // tail</p>', false);
    const paragraphs = document.querySelectorAll('.ql-editor p');
    const urlText = paragraphs[0]!.firstChild!;
    const triggerText = paragraphs[1]!.firstChild!;

    // Caret right after "https://" on line 1 must not trigger
    setCaret(urlText, 'See https://'.length);
    expect(detectComposerSlashTrigger()).toBeNull();

    // Caret right after "//" on line 2 must target only line 2
    setCaret(triggerText, 'Prompt //'.length);
    const span = detectComposerSlashTrigger();
    expect(span).toEqual({
      start: 31,
      end: 33,
      expectedText: 'See https://example.com\nPrompt // tail',
    });

    const selectedNodes: Node[] = [];
    const original = document.execCommand;
    document.execCommand = vi.fn(() => {
      const range = window.getSelection()?.getRangeAt(0);
      if (range) selectedNodes.push(range.startContainer);
      return true;
    });
    try {
      expect(insertComposerText('SUMMARY', span)).toBe(true);
      expect(selectedNodes).toEqual([triggerText]);
    } finally {
      document.execCommand = original;
    }

    // Fallback writeDirectDom path also preserves the URL intact
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('SUMMARY', span)).toBe(true);
      expect(getComposerText()).toBe('See https://example.com\nPrompt SUMMARY tail');
    } finally {
      document.execCommand = original;
    }
  });

  it('rejects stale spans even when a URL now contains // at the same offsets', () => {
    renderComposer('<p>https://example.com</p>', false);
    // Old span from "First //" happened to be [6, 8), which now lands on "//" inside "https://"
    const staleSpan = { start: 6, end: 8, expectedText: 'First //' };

    const calls: Array<{ cmd: string; value?: string; selected: string }> = [];
    const original = document.execCommand;
    document.execCommand = vi.fn((cmd: string, _ui?: boolean, value?: string) => {
      calls.push({
        cmd,
        value,
        selected: window.getSelection()?.toString() ?? '',
      });
      return false;
    });
    try {
      expect(insertComposerText('Fresh prompt', staleSpan)).toBe(true);
      // Falls back cleanly to full replacement instead of splicing into "https://example.com"
      expect(calls).toEqual([
        { cmd: 'insertText', value: 'Fresh prompt', selected: 'https://example.com' },
      ]);
      expect(getComposerText()).toBe('Fresh prompt');
    } finally {
      document.execCommand = original;
    }
  });

  it('skips zero-width spaces across split inline nodes and preserves pending block breaks before bare text or <br>', () => {
    renderComposer('<p>Before <span>/\u200b</span><span>\u200b/</span> after</p>', false);
    const spans = document.querySelectorAll('.ql-editor span');
    const secondSlashNode = spans[1]!.firstChild!;
    setCaret(secondSlashNode, 2);

    const splitSpan = detectComposerSlashTrigger();
    expect(splitSpan).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Before // after',
    });

    let selectedClean = '';
    const original = document.execCommand;
    document.execCommand = vi.fn(() => {
      selectedClean = (window.getSelection()?.toString() ?? '').replace(/\u200b/g, '');
      return true;
    });
    try {
      expect(insertComposerText('SPLIT', splitSpan)).toBe(true);
      expect(selectedClean).toBe('//');
    } finally {
      document.execCommand = original;
    }

    // Block element followed by bare text triggers pendingBlockBreak newline before text.
    renderComposer('<p>Line 1</p>//', false);
    const bareText = document.querySelector('.ql-editor')!.childNodes[1]!;
    setCaret(bareText, 2);
    expect(detectComposerSlashTrigger()).toEqual({
      start: 7,
      end: 9,
      expectedText: 'Line 1\n//',
    });

    // Block element followed by a non-placeholder <br> and caret placed directly on <br>.
    renderComposer('<p>Line 1</p><br>//', false);
    const br = document.querySelector('.ql-editor > br')!;
    setCaret(br, 0);
    expect(detectComposerSlashTrigger()).toBeNull();
    expect(getComposerText()).toBe('Line 1\n\n//');
  });

  it('falls back to full replacement with spliced text when DOM range cannot be mapped cleanly', () => {
    renderComposer('<p>Prefix // suffix</p>', false);
    const pText = document.querySelector('.ql-editor p')!.firstChild!;
    setCaret(pText, 9);
    const span = detectComposerSlashTrigger();
    expect(span).toEqual({ start: 7, end: 9, expectedText: 'Prefix // suffix' });

    // Force findDomRangeForTextSpan to reject the range and hit the full-replacement fallback.
    const toStringSpy = vi.spyOn(Range.prototype, 'toString').mockReturnValueOnce('mismatch');
    const calls: Array<{ cmd: string; value?: string }> = [];
    const original = document.execCommand;
    document.execCommand = vi.fn((cmd: string, _ui?: boolean, value?: string) => {
      calls.push({ cmd, value });
      return true;
    });
    try {
      expect(insertComposerText('BODY', span)).toBe(true);
      expect(calls).toEqual([{ cmd: 'insertText', value: 'Prefix BODY suffix' }]);
    } finally {
      document.execCommand = original;
      toStringSpy.mockRestore();
    }

    // When execCommand returns false in the unmapped-range fallback, writeDirectDom writes spliced text.
    const toStringSpyFallback = vi
      .spyOn(Range.prototype, 'toString')
      .mockReturnValueOnce('mismatch');
    document.execCommand = vi.fn(() => false);
    try {
      expect(insertComposerText('BODY', span)).toBe(true);
      expect(getComposerText()).toBe('Prefix BODY suffix');
    } finally {
      document.execCommand = original;
      toStringSpyFallback.mockRestore();
    }

    // When spliced nextFullText is empty on the unmapped-range fallback, issues execCommand('delete').
    renderComposer('<p>//</p>', false);
    const onlySlash = detectComposerSlashTrigger();
    const toStringSpyDelete = vi.spyOn(Range.prototype, 'toString').mockReturnValueOnce('mismatch');
    const deleteCalls: string[] = [];
    document.execCommand = vi.fn((cmd: string) => {
      deleteCalls.push(cmd);
      return true;
    });
    try {
      expect(insertComposerText('', onlySlash)).toBe(true);
      expect(deleteCalls).toEqual(['delete']);
    } finally {
      document.execCommand = original;
      toStringSpyDelete.mockRestore();
    }
  });

  it('handles stale spans in HTMLTextAreaElement and non-editable textbox elements safely', () => {
    document.body.innerHTML = `<textarea contenteditable="true" role="textbox"></textarea>`;
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Changed draft';
    expect(insertComposerText('Replacement', { start: 0, end: 2, expectedText: '// stale' })).toBe(
      true,
    );
    expect(textarea.value).toBe('Replacement');

    document.body.innerHTML = `<div class="ql-editor" role="textbox" contenteditable="false">readonly</div>`;
    expect(setComposerText('ignored')).toBe(false);
    expect(insertComposerText('ignored', { start: 0, end: 2, expectedText: '//' })).toBe(false);
  });
});
