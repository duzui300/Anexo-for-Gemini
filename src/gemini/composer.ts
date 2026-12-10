import { getComposer } from './selectors';

function readEditableText(composer: HTMLElement): string {
  const raw = (composer.innerText ?? composer.textContent ?? '').replace(/\u200b/g, '');
  return raw.trim().length === 0 ? '' : raw;
}

function normalizeForCompare(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\u200b/g, '').trim();
}

function selectAllIn(composer: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(composer);
  selection.removeAllRanges();
  selection.addRange(range);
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

function trySyntheticPaste(composer: HTMLElement, text: string): boolean {
  if (typeof ClipboardEvent !== 'function' || typeof DataTransfer !== 'function') return false;
  try {
    selectAllIn(composer);
    const data = new DataTransfer();
    data.setData('text/plain', text);
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    composer.dispatchEvent(event);
    return normalizeForCompare(readEditableText(composer)) === normalizeForCompare(text);
  } catch {
    return false;
  }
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

export function setComposerText(text: string): boolean {
  const composer = getComposer();
  if (!composer) return false;

  // Blur any active Shadow DOM overlay input (e.g. PromptPalette) before
  // focusing Gemini's composer so editor commands target the real input.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== composer) {
    active.blur();
  }
  composer.focus();

  if (composer instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(composer, text);
    else composer.value = text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  const editableAttr = composer.getAttribute('contenteditable');
  if (composer.isContentEditable || editableAttr === 'true' || editableAttr === '') {
    const expected = normalizeForCompare(text);

    // Step 1: Clear existing content (e.g. `//`) through the editor's own
    // selectAll + delete path before inserting, so rich-text editors (Quill,
    // Lexical on Island UI) sync their internal selection state.
    selectAllIn(composer);
    if (typeof document.execCommand === 'function') {
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
    }

    if (expected.length === 0) {
      if (readEditableText(composer).length > 0) writeDirectDom(composer, '');
      return true;
    }

    // Step 2: Insert once via execCommand. Only attempt synthetic paste if
    // execCommand did not insert anything; never paste on top of a partial
    // insertion (which would duplicate the prompt text).
    const beforeInsert = normalizeForCompare(readEditableText(composer));
    let applied: boolean;
    if (typeof document.execCommand === 'function') {
      const ok = document.execCommand('insertText', false, text);
      const afterInsert = normalizeForCompare(readEditableText(composer));
      applied = ok && afterInsert === expected;

      if (!applied && afterInsert === beforeInsert) {
        applied = trySyntheticPaste(composer, text);
      }
    } else {
      applied = trySyntheticPaste(composer, text);
    }

    if (!applied) {
      writeDirectDom(composer, text);
    }
    return true;
  }

  return false;
}
