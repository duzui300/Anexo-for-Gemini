import type { Note } from '@/data/schema';
import { getMessageElement, getMessageNodes } from '@/gemini/selectors';
import { findRange, findTarget } from './rail/jump';
import type { ResolvedTheme } from './theme';

export const NOTE_HIGHLIGHT_NAME = 'anexo-note-highlight';
export const NOTE_HIGHLIGHT_STYLE_ID = 'anexo-note-highlight-style';

const HIGHLIGHT_COLORS: Record<ResolvedTheme, string> = {
  light: 'rgba(253, 214, 99, 0.42)',
  dark: 'rgba(253, 214, 99, 0.26)',
};

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): unknown;
  delete(name: string): boolean;
}

type HighlightCtor = new (...ranges: AbstractRange[]) => unknown;

interface HighlightApi {
  registry: HighlightRegistryLike;
  Highlight: HighlightCtor;
}

function getHighlightApi(): HighlightApi | null {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return null;
  const registry = (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights;
  const HighlightCtor = (window as unknown as { Highlight?: HighlightCtor }).Highlight;
  if (
    !registry ||
    typeof registry.set !== 'function' ||
    typeof registry.delete !== 'function' ||
    typeof HighlightCtor !== 'function'
  ) {
    return null;
  }
  return { registry, Highlight: HighlightCtor };
}

export function supportsCssHighlights(): boolean {
  return getHighlightApi() !== null;
}

function buildHighlightCss(theme: ResolvedTheme): string {
  return `::highlight(${NOTE_HIGHLIGHT_NAME}) {\n  background-color: ${HIGHLIGHT_COLORS[theme]};\n}\n`;
}

function ensureStyleElement(theme: ResolvedTheme): HTMLStyleElement | null {
  if (typeof document === 'undefined') return null;
  const container = document.head ?? document.documentElement;
  if (!container) return null;
  let style = document.getElementById(NOTE_HIGHLIGHT_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = NOTE_HIGHLIGHT_STYLE_ID;
    container.append(style);
  }
  style.dataset.axTheme = theme;
  style.textContent = buildHighlightCss(theme);
  return style;
}

function resolveNoteRange(note: Note, messageCount: number): Range | null {
  const anchorText = note.anchorText?.trim();
  if (!anchorText) return null;

  const hit = findTarget({
    messageId: note.messageId,
    index: note.messageIndex,
    total: messageCount || note.messageIndex + 1,
    preview: anchorText,
    role: note.role,
    passageAnchor: true,
  });
  if (hit) {
    const range = findRange(hit.element, anchorText);
    if (range) return range;
  }

  if (note.messageId) {
    const fallbackElement = getMessageElement(note.messageId);
    if (fallbackElement && fallbackElement !== hit?.element) {
      return findRange(fallbackElement, anchorText);
    }
  }

  return null;
}

export interface NoteHighlightInput {
  conversationId: string | null;
  notes: Readonly<Record<string, Note>>;
  enabled: boolean;
}

export interface NoteHighlightController {
  setTheme: (theme: ResolvedTheme) => void;
  sync: (input: NoteHighlightInput) => void;
  refresh: () => void;
  scheduleRefresh: (debounceMs?: number) => void;
  hasDetachedRanges: () => boolean;
  clear: () => void;
  destroy: () => void;
}

/**
 * Paints persistent inline highlights for saved notes in the active Gemini
 * conversation using the CSS Custom Highlight API without mutating message DOM.
 */
export function createNoteHighlightController(): NoteHighlightController {
  let currentTheme: ResolvedTheme = 'light';
  let lastInput: NoteHighlightInput = { conversationId: null, notes: {}, enabled: false };
  let activeRanges: Range[] = [];
  let timer: number | null = null;
  let destroyed = false;

  const cancelPending = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  const clear = () => {
    cancelPending();
    activeRanges = [];
    const api = getHighlightApi();
    if (!api) return;
    try {
      api.registry.delete(NOTE_HIGHLIGHT_NAME);
    } catch {
      // Ignore registry errors in partial or torn-down environments.
    }
  };

  const paint = () => {
    if (destroyed) return;
    const api = getHighlightApi();
    if (!api) {
      activeRanges = [];
      return;
    }

    const { conversationId, notes, enabled } = lastInput;
    if (!enabled || !conversationId) {
      clear();
      return;
    }

    const activeNotes = Object.values(notes).filter(
      (note) =>
        note.conversationId === conversationId &&
        typeof note.anchorText === 'string' &&
        note.anchorText.trim().length > 0,
    );

    if (activeNotes.length === 0) {
      clear();
      return;
    }

    ensureStyleElement(currentTheme);

    const messageCount = getMessageNodes().length;
    const ranges: Range[] = [];
    for (const note of activeNotes) {
      const range = resolveNoteRange(note, messageCount);
      if (range) ranges.push(range);
    }

    activeRanges = ranges;
    if (ranges.length === 0) {
      try {
        api.registry.delete(NOTE_HIGHLIGHT_NAME);
      } catch {
        // Ignore registry errors.
      }
      return;
    }

    try {
      api.registry.set(NOTE_HIGHLIGHT_NAME, new api.Highlight(...ranges));
    } catch {
      activeRanges = [];
    }
  };

  return {
    setTheme(theme: ResolvedTheme) {
      currentTheme = theme;
      if (destroyed || !supportsCssHighlights()) return;
      ensureStyleElement(theme);
    },
    sync(input: NoteHighlightInput) {
      lastInput = input;
      cancelPending();
      paint();
    },
    refresh() {
      cancelPending();
      paint();
    },
    scheduleRefresh(debounceMs = 250) {
      if (destroyed || !supportsCssHighlights()) return;
      cancelPending();
      timer = window.setTimeout(() => {
        timer = null;
        paint();
      }, debounceMs);
    },
    hasDetachedRanges() {
      return activeRanges.some(
        (range) =>
          range.collapsed || !range.startContainer.isConnected || !range.endContainer.isConnected,
      );
    },
    clear,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clear();
      if (typeof document !== 'undefined') {
        document.getElementById(NOTE_HIGHLIGHT_STYLE_ID)?.remove();
      }
    },
  };
}
