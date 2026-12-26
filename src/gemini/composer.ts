import { findSlashTrigger } from '@/domain/prompt-trigger';
import { getComposer } from './selectors';

export interface ComposerReplacementSpan {
  start: number;
  end: number;
  expectedText: string;
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI']);

interface TextCharMapping {
  node: Text;
  offset: number;
}

interface CaretPosition {
  node: Node;
  offset: number;
}

interface LinearizedComposer {
  text: string;
  caretOffset: number | null;
  chars: Array<TextCharMapping | null>;
}

function isPlaceholderBr(br: Element, block: Element | null): boolean {
  if (!block) return false;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node as Text).data.replace(/\u200b/g, '').length > 0) {
        return false;
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName.toUpperCase();
      if (BLOCK_TAGS.has(tag)) return false;
      if (tag === 'BR' && el !== br) return false;
    }
    node = walker.nextNode();
  }
  return true;
}

function linearizeComposerDom(
  composer: HTMLElement,
  caret: CaretPosition | null = null,
): LinearizedComposer {
  const parts: string[] = [];
  const chars: Array<TextCharMapping | null> = [];
  let caretOffset: number | null = null;
  let pendingBlockBreak = false;
  let hasInlineContent = false;

  const pushNewline = () => {
    parts.push('\n');
    chars.push(null);
  };

  const pushChar = (ch: string, node: Text, offset: number) => {
    parts.push(ch);
    chars.push({ node, offset });
  };

  const walk = (node: Node, currentBlock: Element | null): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const data = textNode.data;
      const hasVisibleText = data.replace(/\u200b/g, '').length > 0;
      if (hasVisibleText && pendingBlockBreak) {
        pushNewline();
        pendingBlockBreak = false;
      }

      const isCaretNode = caret !== null && caret.node === textNode;
      const clampedCaretOffset = isCaretNode
        ? Math.max(0, Math.min(caret.offset, data.length))
        : -1;

      for (let i = 0; i < data.length; i += 1) {
        if (isCaretNode && i === clampedCaretOffset) {
          caretOffset = chars.length;
        }
        const ch = data[i]!;
        if (ch === '\u200b') continue;
        pushChar(ch, textNode, i);
        hasInlineContent = true;
      }

      if (isCaretNode && clampedCaretOffset === data.length) {
        caretOffset = chars.length;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as Element;
    const tag = el.tagName.toUpperCase();

    if (tag === 'BR') {
      if (caret !== null && caret.node === el) {
        caretOffset = chars.length;
      }
      if (!isPlaceholderBr(el, currentBlock)) {
        if (pendingBlockBreak) {
          pushNewline();
          pendingBlockBreak = false;
        }
        pushNewline();
        hasInlineContent = true;
      }
      return;
    }

    const isBlock = el !== composer && BLOCK_TAGS.has(tag);
    if (isBlock && (pendingBlockBreak || hasInlineContent)) {
      pushNewline();
      pendingBlockBreak = false;
      hasInlineContent = false;
    }

    const isCaretNode = caret !== null && caret.node === el;
    const children = el.childNodes;
    const clampedCaretOffset = isCaretNode
      ? Math.max(0, Math.min(caret.offset, children.length))
      : -1;
    const nextBlock = isBlock ? el : currentBlock;

    for (let i = 0; i < children.length; i += 1) {
      if (isCaretNode && i === clampedCaretOffset) {
        caretOffset = chars.length;
      }
      walk(children[i]!, nextBlock);
    }

    if (isCaretNode && clampedCaretOffset === children.length) {
      caretOffset = chars.length;
    }

    if (isBlock) {
      pendingBlockBreak = true;
      hasInlineContent = false;
    }
  };

  walk(composer, null);

  return {
    text: parts.join(''),
    caretOffset,
    chars,
  };
}

function normalizeEditableText(raw: string): string {
  return raw.trim().length === 0 ? '' : raw;
}

function readEditableText(composer: HTMLElement): string {
  return normalizeEditableText(linearizeComposerDom(composer).text);
}

function focusComposer(composer: HTMLElement): void {
  // Blur any active Shadow DOM overlay input (e.g. PromptPalette) before
  // focusing Gemini's composer so editor commands target the real input.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== composer) {
    active.blur();
  }
  composer.focus();
}

function selectAllIn(composer: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(composer);
  selection.removeAllRanges();
  selection.addRange(range);
  // Rich-text editors (Lexical on Island UI, Quill) track selection via
  // `selectionchange`, which fires asynchronously on its own. Dispatching it
  // synchronously ensures the editor's internal selection covers the full
  // contents (e.g. `//`) before `execCommand` replaces it.
  document.dispatchEvent(new Event('selectionchange'));
}

function findDomRangeForTextSpan(
  model: LinearizedComposer,
  start: number,
  end: number,
  expectedSlice: string,
): Range | null {
  if (start < 0 || end > model.text.length || start >= end) return null;
  if (model.text.slice(start, end) !== expectedSlice) return null;

  const startMapping = model.chars[start];
  const endMapping = model.chars[end - 1];
  if (!startMapping || !endMapping) return null;

  const range = document.createRange();
  range.setStart(startMapping.node, startMapping.offset);
  range.setEnd(endMapping.node, endMapping.offset + 1);
  if (range.toString().replace(/\u200b/g, '') === expectedSlice) {
    return range;
  }

  return null;
}

function selectRangeIn(composer: HTMLElement, range: Range): boolean {
  const selection = window.getSelection();
  if (
    !selection ||
    !composer.contains(range.startContainer) ||
    !composer.contains(range.endContainer)
  ) {
    return false;
  }
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
  return true;
}

function collapseToEnd(composer: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const end = document.createRange();
  end.selectNodeContents(composer);
  end.collapse(false);
  selection.removeAllRanges();
  selection.addRange(end);
}

function writeDirectDom(composer: HTMLElement, text: string): void {
  if (composer.classList.contains('ql-editor')) {
    composer.replaceChildren();
    const lines = text.length > 0 ? text.split('\n') : [''];
    for (const line of lines) {
      const p = document.createElement('p');
      if (line.length > 0) p.textContent = line;
      else p.appendChild(document.createElement('br'));
      composer.appendChild(p);
    }
    composer.classList.toggle('ql-blank', text.length === 0);
  } else {
    composer.textContent = text;
  }
  composer.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      inputType: text === '' ? 'deleteContentBackward' : 'insertText',
      data: text || null,
    }),
  );
  composer.dispatchEvent(new Event('change', { bubbles: true }));
  collapseToEnd(composer);
}

function isEditableElement(composer: HTMLElement): boolean {
  const editableAttr = composer.getAttribute('contenteditable');
  return composer.isContentEditable || editableAttr === 'true' || editableAttr === '';
}

function writeTextareaValue(composer: HTMLTextAreaElement, text: string, caretPos?: number): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) setter.call(composer, text);
  else composer.value = text;
  if (typeof caretPos === 'number') {
    composer.setSelectionRange(caretPos, caretPos);
  }
  composer.dispatchEvent(new Event('input', { bubbles: true }));
  composer.dispatchEvent(new Event('change', { bubbles: true }));
}

export function getComposerText(): string {
  const composer = getComposer();
  if (!composer) return '';
  if (composer instanceof HTMLTextAreaElement) return composer.value;
  // Do not trust Quill's `ql-blank` class: a programmatic fill or paste can
  // leave it stale while the editor already holds text. Trim only to decide
  // whether the editor is empty, and keep the original text otherwise.
  return readEditableText(composer);
}

export function detectComposerSlashTrigger(): ComposerReplacementSpan | null {
  const composer = getComposer();
  if (!composer) return null;

  if (composer instanceof HTMLTextAreaElement) {
    const text = composer.value;
    const caret = composer.selectionStart === composer.selectionEnd ? composer.selectionEnd : null;
    const match = findSlashTrigger(text, caret);
    return match ? { ...match, expectedText: text } : null;
  }

  if (!isEditableElement(composer)) return null;

  const selection = window.getSelection();
  const caret =
    selection &&
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    selection.focusNode &&
    composer.contains(selection.focusNode)
      ? { node: selection.focusNode, offset: selection.focusOffset }
      : null;

  const { text: rawText, caretOffset } = linearizeComposerDom(composer, caret);
  const text = normalizeEditableText(rawText);
  if (caretOffset !== null && caretOffset < 2) return null;
  const match = findSlashTrigger(text, text.length === 0 ? null : caretOffset);
  return match ? { ...match, expectedText: text } : null;
}

function isValidReplacementSpan(currentText: string, span: ComposerReplacementSpan): boolean {
  return (
    currentText === span.expectedText &&
    span.start >= 0 &&
    span.end <= currentText.length &&
    span.start < span.end &&
    currentText.slice(span.start, span.end) === '//'
  );
}

export function setComposerText(text: string): boolean {
  const composer = getComposer();
  if (!composer) return false;

  focusComposer(composer);

  if (composer instanceof HTMLTextAreaElement) {
    writeTextareaValue(composer, text, text.length);
    return true;
  }

  if (isEditableElement(composer)) {
    selectAllIn(composer);

    // Emit a single insertion command: React/Lexical editors apply `beforeinput`
    // asynchronously, so checking innerText synchronously and firing a second
    // paste/DOM fallback would duplicate the inserted text.
    const inserted =
      typeof document.execCommand === 'function' &&
      (text === ''
        ? document.execCommand('delete', false)
        : document.execCommand('insertText', false, text));

    if (!inserted) {
      writeDirectDom(composer, text);
    }
    return true;
  }

  return false;
}

/**
 * Replaces only the active `//` trigger span when inserting mid-draft, falling
 * back safely to `setComposerText` if the span is missing or no longer valid.
 * Always issues at most one `execCommand` per commit for Lexical/Quill safety.
 */
export function insertComposerText(text: string, span?: ComposerReplacementSpan | null): boolean {
  if (!span) return setComposerText(text);

  const composer = getComposer();
  if (!composer) return false;

  if (composer instanceof HTMLTextAreaElement) {
    const currentText = composer.value;
    if (!isValidReplacementSpan(currentText, span)) {
      return setComposerText(text);
    }

    const nextFullText = currentText.slice(0, span.start) + text + currentText.slice(span.end);
    focusComposer(composer);
    writeTextareaValue(composer, nextFullText, span.start + text.length);
    return true;
  }

  if (isEditableElement(composer)) {
    const model = linearizeComposerDom(composer);
    const currentText = normalizeEditableText(model.text);
    if (!isValidReplacementSpan(currentText, span)) {
      return setComposerText(text);
    }

    const nextFullText = currentText.slice(0, span.start) + text + currentText.slice(span.end);
    focusComposer(composer);

    const domRange = findDomRangeForTextSpan(model, span.start, span.end, '//');
    if (domRange && selectRangeIn(composer, domRange)) {
      const inserted =
        typeof document.execCommand === 'function' &&
        (text === ''
          ? document.execCommand('delete', false)
          : document.execCommand('insertText', false, text));
      if (!inserted) {
        writeDirectDom(composer, nextFullText);
      }
      return true;
    }

    // If the DOM range could not be mapped cleanly, replace all content with
    // the already-spliced `nextFullText` in a single command.
    selectAllIn(composer);
    const inserted =
      typeof document.execCommand === 'function' &&
      (nextFullText === ''
        ? document.execCommand('delete', false)
        : document.execCommand('insertText', false, nextFullText));
    if (!inserted) {
      writeDirectDom(composer, nextFullText);
    }
    return true;
  }

  return false;
}
