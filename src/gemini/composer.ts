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
  // focusing Gemini's composer so execCommand/paste target the real editor.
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
    selectAllIn(composer);

    let applied = false;
    if (typeof document.execCommand === 'function') {
      const ok =
        text === ''
          ? document.execCommand('delete', false)
          : document.execCommand('insertText', false, text);
      // Verify the editor actually reflects `text`: Chrome + Shadow DOM overlays
      // or React/Lexical editors (Island UI) can return `true` while leaving
      // the previous text (`//`) untouched.
      applied = ok && normalizeForCompare(readEditableText(composer)) === expected;
    }

    if (!applied && text.length > 0) {
      applied = trySyntheticPaste(composer, text);
    }

    if (!applied) {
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
    return true;
  }

  return false;
}
