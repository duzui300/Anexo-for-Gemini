import { getComposer } from './selectors';

export function getComposerText(): string {
  const composer = getComposer();
  if (!composer) return '';
  if (composer instanceof HTMLTextAreaElement) return composer.value;
  if (composer.classList.contains('ql-blank')) return '';
  const text = composer.innerText ?? composer.textContent ?? '';
  return text === '\n' ? '' : text;
}

export function setComposerText(text: string): boolean {
  const composer = getComposer();
  if (!composer) return false;

  composer.focus();

  if (composer instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(composer, text);
    else composer.value = text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  if (composer.isContentEditable) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection?.removeAllRanges();
    selection?.addRange(range);

    const inserted =
      typeof document.execCommand === 'function' &&
      (text === ''
        ? document.execCommand('delete', false)
        : document.execCommand('insertText', false, text));

    if (!inserted) {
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
      const end = document.createRange();
      end.selectNodeContents(composer);
      end.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(end);
    }
    return true;
  }

  return false;
}
