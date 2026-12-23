import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { requestPromptInsert } from '@/features/prompts/insert-prompt';
import { getComposer } from '@/gemini/selectors';
import type { Prompt } from '@/data/schema';
import { t } from '@/i18n';
import { useDbStore, useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { handoffFocusToNextLayer, useDialogFocus } from '@/ui/use-dialog-focus';

function preview(text: string, length = 140): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, length);
}

function PromptPaletteInner({ onClose }: { onClose: () => void }) {
  const openCommandCenter = useUiStore((state) => state.openCommandCenter);
  const promptPaletteSpan = useUiStore((state) => state.promptPaletteSpan);
  const prompts = useDbStore((state) => state.db.prompts);
  const settings = useSettings();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [bottomInset, setBottomInset] = useState(96);
  const [maxHeight, setMaxHeight] = useState(560);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const focusLayer = useDialogFocus(dialogRef, onClose, inputRef);

  useEffect(() => {
    const update = () => {
      const composer = getComposer();
      const top = composer?.getBoundingClientRect().top;
      if (!top || top <= 0) {
        setBottomInset(96);
        setMaxHeight(Math.min(window.innerHeight * 0.62, 640));
        return;
      }
      setBottomInset(Math.max(24, window.innerHeight - top + 8));
      setMaxHeight(Math.max(200, Math.min(window.innerHeight * 0.62, top - 32)));
    };
    update();
    const interval = window.setInterval(update, 1000);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, []);

  const items = useMemo(() => {
    if (!settings.features.promptLibrary) return [];
    const needle = query.trim().toLowerCase();
    return Object.values(prompts)
      .filter(
        (prompt) =>
          !needle ||
          prompt.label.toLowerCase().includes(needle) ||
          prompt.content.toLowerCase().includes(needle),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [prompts, query, settings.features.promptLibrary]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (active >= items.length) setActive(Math.max(0, items.length - 1));
  }, [items.length, active]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-prompt-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (prompt: Prompt) => {
    const result = requestPromptInsert(prompt, { span: promptPaletteSpan });
    if (result === 'inserted') {
      focusLayer.skipNextRestore();
      onClose();
      return;
    }
    if (result === 'modal') {
      handoffFocusToNextLayer(getComposer());
      focusLayer.skipNextRestore();
      onClose();
    }
  };

  return (
    <div
      className="ax-backdrop ax-prompt-backdrop"
      style={{ paddingBottom: bottomInset }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ax-prompt-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('prompts.title')}
        style={{ maxHeight }}
      >
        <div className="ax-prompt-palette__search">
          <Search size={15} />
          <input
            ref={inputRef}
            className="ax-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="ax-prompt-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={
              items[active] ? `ax-prompt-item-${items[active]!.id}` : undefined
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('prompts.palettePlaceholder')}
            aria-label={t('prompts.palettePlaceholder')}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActive((current) => Math.min(Math.max(0, items.length - 1), current + 1));
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActive((current) => Math.max(0, current - 1));
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                const prompt = items[active];
                if (prompt) choose(prompt);
              }
            }}
          />
        </div>

        {!settings.features.promptLibrary ? (
          <div className="ax-empty">{t('prompts.disabled')}</div>
        ) : items.length === 0 ? (
          <div className="ax-empty">
            {t('prompts.noResults')}
            <br />
            <button
              type="button"
              className="ax-btn"
              style={{ marginTop: 8 }}
              onClick={() => {
                focusLayer.skipNextRestore();
                onClose();
                openCommandCenter('library');
              }}
            >
              {t('prompts.openLibrary')}
            </button>
          </div>
        ) : (
          <div
            ref={listRef}
            id="ax-prompt-palette-list"
            className="ax-prompt-palette__list"
            role="listbox"
          >
            {items.map((prompt, index) => (
              <button
                key={prompt.id}
                id={`ax-prompt-item-${prompt.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                data-prompt-index={index}
                aria-selected={index === active}
                className="ax-prompt-palette__item"
                data-active={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(prompt)}
              >
                <span className="ax-prompt-palette__label">{prompt.label}</span>
                <span className="ax-prompt-palette__preview">{preview(prompt.content)}</span>
                {index === active ? (
                  <span className="ax-prompt-palette__enter">
                    <CornerDownLeft size={12} />
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        )}

        <div className="ax-prompt-palette__footer">
          <span>{t('prompts.paletteHint')}</span>
        </div>
      </div>
    </div>
  );
}

export function PromptPalette() {
  const open = useUiStore((state) => state.promptPaletteOpen);
  const close = useUiStore((state) => state.closePromptPalette);

  if (!open) return null;
  return <PromptPaletteInner onClose={close} />;
}
