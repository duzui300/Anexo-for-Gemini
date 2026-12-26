import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PromptPalette } from '@/app/overlay/PromptPalette';
import { useUiStore } from '@/stores/ui-store';
import {
  dispatchTrustedKeyDown,
  makePrompt,
  mountComposerFixture,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

const mocks = vi.hoisted(() => ({
  requestPromptInsert: vi.fn<() => 'inserted' | 'modal' | 'no-composer'>(() => 'inserted'),
}));

vi.mock('@/features/prompts/insert-prompt', () => ({
  requestPromptInsert: mocks.requestPromptInsert,
}));

let originalInnerHeight: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  Object.defineProperty(window, 'innerHeight', {
    value: 900,
    writable: true,
    configurable: true,
  });

  mocks.requestPromptInsert.mockReset().mockReturnValue('inserted');

  seedOverlayDb((db) => {
    db.settings.features.promptLibrary = true;
    db.prompts.p1 = makePrompt({
      id: 'p1',
      label: 'Code Review',
      content: 'Check for security and edge cases',
      updatedAt: 200,
    });
    db.prompts.p2 = makePrompt({
      id: 'p2',
      label: 'Release Summary',
      content: 'Draft changelog notes for {{version}}',
      updatedAt: 500,
    });
    db.prompts.p3 = makePrompt({
      id: 'p3',
      label: 'SQL Optimizer',
      content: 'Analyze query execution plan',
      updatedAt: 100,
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalInnerHeight) {
    Object.defineProperty(window, 'innerHeight', originalInnerHeight);
  }
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('PromptPalette', () => {
  it('renders nothing when closed and shows disabled state when promptLibrary is off', () => {
    render(<PromptPalette />);
    expect(screen.queryByRole('dialog', { name: 'Prompt library' })).not.toBeInTheDocument();

    act(() => {
      seedOverlayDb((db) => {
        db.settings.features.promptLibrary = false;
      });
      useUiStore.getState().openPromptPalette();
    });
    expect(
      screen.getByText('Prompt library is turned off in the Command Center features.'),
    ).toBeInTheDocument();
  });

  it('sorts prompts by updatedAt, filters by label or content, and navigates with keyboard', () => {
    useUiStore.getState().openPromptPalette();
    render(<PromptPalette />);

    const input = screen.getByRole('combobox');
    const options = screen.getAllByRole('option');
    expect(options.map((el) => el.id)).toEqual([
      'ax-prompt-item-p2',
      'ax-prompt-item-p1',
      'ax-prompt-item-p3',
    ]);
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p2');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p1');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p3');

    // Clamps at last item and moves back up.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p3');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p1');

    // Filter by content resets active index to 0.
    fireEvent.change(input, { target: { value: 'execution plan' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p3');

    // Filter by label
    fireEvent.change(input, { target: { value: 'Code Review' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(input).toHaveAttribute('aria-activedescendant', 'ax-prompt-item-p1');
  });

  it('inserts selected prompt with promptPaletteSpan on Enter or click and handles modal/no-composer results', () => {
    const span = { start: 4, end: 6, expectedText: 'Hi //' };
    useUiStore.getState().openPromptPalette(span);
    render(<PromptPalette />);

    const input = screen.getByRole('combobox');

    // Stays open when composer is missing.
    mocks.requestPromptInsert.mockReturnValueOnce('no-composer');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.requestPromptInsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'p2' }), {
      span,
    });
    expect(useUiStore.getState().promptPaletteOpen).toBe(true);

    // Closes on modal handoff (variable prompt).
    mocks.requestPromptInsert.mockReturnValueOnce('modal');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);

    // Reopen and click to insert plain prompt.
    act(() => {
      useUiStore.getState().openPromptPalette(null);
    });
    mocks.requestPromptInsert.mockReturnValueOnce('inserted');
    fireEvent.click(screen.getByRole('option', { name: /Code Review/ }));
    expect(mocks.requestPromptInsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), {
      span: null,
    });
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
  });

  it('shows empty state with Open Command Center button that opens library section', () => {
    useUiStore.getState().openPromptPalette();
    render(<PromptPalette />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'nonexistent prompt' } });

    expect(screen.getByText('No prompts yet. Add one above.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Command Center' }));

    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    expect(useUiStore.getState().commandCenterSection).toBe('library');
  });

  it('computes composer-relative positioning, updates on resize/interval, and closes on Escape or backdrop click', () => {
    const fixture = mountComposerFixture({
      text: '//',
      rect: { left: 100, top: 700, width: 600, height: 48 },
    });
    useUiStore.getState().openPromptPalette();
    render(<PromptPalette />);

    const backdrop = document.querySelector<HTMLElement>('.ax-prompt-backdrop')!;
    const dialog = screen.getByRole('dialog', { name: 'Prompt library' });

    // bottomInset = Math.max(24, 900 - 700 + 8) = 208
    // maxHeight = Math.max(200, Math.min(900 * 0.62, 700 - 32)) = 558
    expect(backdrop).toHaveStyle({ paddingBottom: '208px' });
    expect(dialog).toHaveStyle({ maxHeight: '558px' });

    // Fallback when composer top <= 0
    fixture.setRect({ left: 100, top: 0, width: 600, height: 48 });
    act(() => {
      fireEvent(window, new Event('resize'));
    });
    expect(backdrop).toHaveStyle({ paddingBottom: '96px' });

    // Escape closes palette
    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);

    // Backdrop mousedown closes palette
    act(() => {
      useUiStore.getState().openPromptPalette();
    });
    fireEvent.mouseDown(document.querySelector<HTMLElement>('.ax-prompt-backdrop')!);
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
  });
});
