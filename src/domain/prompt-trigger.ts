export interface SlashTriggerRange {
  start: number;
  end: number;
}

/**
 * Detects a `//` prompt palette trigger at start-of-input or immediately after
 * whitespace, ignoring URLs like `https://` and non-whitespace prefixes like `foo//`.
 */
export function findSlashTrigger(
  text: string,
  caretOffset?: number | null,
): SlashTriggerRange | null {
  if (typeof caretOffset === 'number' && caretOffset >= 2 && caretOffset <= text.length) {
    if (text.slice(caretOffset - 2, caretOffset) !== '//') return null;
    if (caretOffset === 2 || /\s/.test(text[caretOffset - 3]!)) {
      return { start: caretOffset - 2, end: caretOffset };
    }
    return null;
  }

  // Fallback when selection offset is unavailable: check the end of the draft,
  // ignoring trailing newlines that rich-text editors sometimes append.
  const withoutTrailingNewlines = text.replace(/\n+$/, '');
  const end = withoutTrailingNewlines.length;
  if (end < 2 || withoutTrailingNewlines.slice(end - 2, end) !== '//') return null;
  if (end === 2 || /\s/.test(withoutTrailingNewlines[end - 3]!)) {
    return { start: end - 2, end };
  }
  return null;
}
