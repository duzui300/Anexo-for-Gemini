import { getComposer } from './selectors';

function readEditableText(composer: HTMLElement): string {
  const raw = (composer.innerText ?? composer.textContent ?? '').replace(/\u200b/g, '');
  return raw.trim().length === 0 ? '' : raw;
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
