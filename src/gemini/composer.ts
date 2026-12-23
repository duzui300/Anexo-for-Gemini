import { findSlashTrigger } from '@/domain/prompt-trigger';
import { getComposer } from './selectors';

export interface ComposerReplacementSpan {
  start: number;
  end: number;
  expectedText: string;
}

function readEditableText(composer: HTMLElement): string {
  const raw = (composer.innerText ?? composer.textContent ?? '').replace(/\u200b/g, '');
  return raw.trim().length === 0 ? '' : raw;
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
  composer: HTMLElement,
  start: number,
  end: number,
  expectedSlice: string,
): Range | null {
  const walker = document.createTreeWalker(composer, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    textNodes.push(node as Text);
    node = walker.nextNode();
  }

  let cursor = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;

  for (const textNode of textNodes) {
    const raw = textNode.data;
    for (let i = 0; i < raw.length; i += 1) {
      if (raw[i] === '\u200b') continue;
      if (startNode === null && cursor === start) {
        startNode = textNode;
        startOffset = i;
      }
      cursor += 1;
      if (endNode === null && cursor === end) {
        endNode = textNode;
        endOffset = i + 1;
        break;
      }
    }
    if (startNode && endNode) break;
  }

  if (startNode && endNode) {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    if (range.toString().replace(/\u200b/g, '') === expectedSlice) {
      return range;
    }
  }

  // Fallback for multi-block editors where innerText includes block newlines
  // absent from text nodes: locate the matching trigger token near the end.
  for (let i = textNodes.length - 1; i >= 0; i -= 1) {
    const textNode = textNodes[i]!;
    const idx = textNode.data.lastIndexOf(expectedSlice);
    if (idx !== -1) {
      const range = document.createRange();
      range.setStart(textNode, idx);
      range.setEnd(textNode, idx + expectedSlice.length);
      if (range.toString().replace(/\u200b/g, '') === expectedSlice) {
        return range;
      }
    }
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

  const text = readEditableText(composer);
  let caretOffset: number | null = null;
  const selection = window.getSelection();
  if (
    selection &&
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    selection.focusNode &&
    composer.contains(selection.focusNode)
  ) {
    const prefixRange = document.createRange();
    prefixRange.selectNodeContents(composer);
    prefixRange.setEnd(selection.focusNode, selection.focusOffset);
    const prefixText = prefixRange.toString().replace(/\u200b/g, '');
    if (text.startsWith(prefixText)) {
      caretOffset = prefixText.length;
    }
  }

  const match = findSlashTrigger(text, caretOffset);
  return match ? { ...match, expectedText: text } : null;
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

  const currentText = getComposerText();
  const isValidSpan =
    span.start >= 0 &&
    span.end <= currentText.length &&
    span.start < span.end &&
    currentText.slice(span.start, span.end) === '//';

  if (!isValidSpan) {
    return setComposerText(text);
  }

  const nextFullText = currentText.slice(0, span.start) + text + currentText.slice(span.end);

  focusComposer(composer);

  if (composer instanceof HTMLTextAreaElement) {
    writeTextareaValue(composer, nextFullText, span.start + text.length);
    return true;
  }

  if (isEditableElement(composer)) {
    const domRange = findDomRangeForTextSpan(composer, span.start, span.end, '//');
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
