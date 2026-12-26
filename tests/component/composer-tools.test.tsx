import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ComposerTools } from '@/app/overlay/ComposerTools';
import { useUiStore } from '@/stores/ui-store';
import {
  dispatchTrustedClick,
  dispatchTrustedInput,
  dispatchTrustedKeyDown,
  mountComposerFixture,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

beforeEach(() => {
  vi.useFakeTimers();
  seedOverlayDb((db) => {
    db.settings.features.promptOptimizer = true;
    db.settings.features.promptLibrary = true;
    db.settings.ai.enabled = true;
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('ComposerTools', () => {
  it('hides the floating Optimize chip when optimizer feature or AI is disabled', () => {
    mountComposerFixture({ text: 'Draft prompt' });
    seedOverlayDb((db) => {
      db.settings.features.promptOptimizer = false;
      db.settings.ai.enabled = true;
    });

    const { rerender } = render(<ComposerTools />);
    expect(screen.queryByRole('button', { name: 'Polish prompt' })).not.toBeInTheDocument();

    act(() => {
      seedOverlayDb((db) => {
        db.settings.features.promptOptimizer = true;
        db.settings.ai.enabled = false;
      });
    });
    rerender(<ComposerTools />);
    expect(screen.queryByRole('button', { name: 'Polish prompt' })).not.toBeInTheDocument();

    dispatchTrustedKeyDown(window, { key: 'E', ctrlKey: true, shiftKey: true });
    expect(useUiStore.getState().optimizerOpen).toBe(false);
  });

  it('positions the floating Optimize chip from composer bounds and hides when empty or zero-sized', () => {
    const fixture = mountComposerFixture({
      text: 'Summarize this architecture',
      rect: { left: 100.4, top: 320.2, width: 500, height: 44 },
    });

    render(<ComposerTools />);
    const chip = screen.getByRole('button', { name: 'Polish prompt' });
    const container = chip.parentElement as HTMLElement;
    expect(container).toHaveStyle({ left: '108px', top: '290px' });

    // Clamps to minimum 8px inset when composer is near top-left edge.
    fixture.setRect({ left: 0, top: 10, width: 400, height: 40 });
    act(() => {
      fireEvent(window, new Event('resize'));
    });
    expect(container).toHaveStyle({ left: '8px', top: '8px' });

    // Hides when composer becomes empty.
    fixture.setText('   ');
    act(() => {
      fireEvent(fixture.composer, new Event('input', { bubbles: true }));
    });
    expect(screen.queryByRole('button', { name: 'Polish prompt' })).not.toBeInTheDocument();

    // Restores on compositionend when text returns.
    fixture.setText('Restored draft');
    fixture.setRect({ left: 200, top: 400, width: 400, height: 40 });
    act(() => {
      fireEvent(fixture.composer, new Event('compositionend', { bubbles: true }));
    });
    expect(screen.getByRole('button', { name: 'Polish prompt' }).parentElement).toHaveStyle({
      left: '208px',
      top: '370px',
    });

    // Hides on interval when composer collapses to zero dimensions.
    fixture.setRect({ left: 200, top: 400, width: 0, height: 0 });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('button', { name: 'Polish prompt' })).not.toBeInTheDocument();
  });

  it('opens OptimizerDialog with composer text on chip click and Ctrl/Cmd+Shift+E', () => {
    const fixture = mountComposerFixture({ text: 'Explain quantum tunneling' });
    render(<ComposerTools />);

    dispatchTrustedClick(screen.getByRole('button', { name: 'Polish prompt' }));
    expect(useUiStore.getState().optimizerOpen).toBe(true);
    expect(useUiStore.getState().optimizerInput).toBe('Explain quantum tunneling');
    expect(useUiStore.getState().optimizerAutoRun).toBe(true);

    act(() => {
      useUiStore.getState().closeOptimizer();
    });

    fixture.setText('Refine this SQL query');
    const ctrlEvent = dispatchTrustedKeyDown(window, {
      key: 'E',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(ctrlEvent.defaultPrevented).toBe(true);
    expect(useUiStore.getState().optimizerOpen).toBe(true);
    expect(useUiStore.getState().optimizerInput).toBe('Refine this SQL query');
    expect(useUiStore.getState().optimizerAutoRun).toBe(true);

    act(() => {
      useUiStore.getState().closeOptimizer();
    });

    const metaEvent = dispatchTrustedKeyDown(window, {
      key: 'e',
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(metaEvent.defaultPrevented).toBe(true);
    expect(useUiStore.getState().optimizerOpen).toBe(true);
    expect(useUiStore.getState().optimizerAutoRun).toBe(true);
  });

  it('opens PromptPalette when typing // inside the composer and ignores non-composer input or disabled feature', () => {
    const fixture = mountComposerFixture({ text: 'Hello //' });
    fixture.setCaretAtEnd();
    render(<ComposerTools />);

    // Input outside composer is ignored.
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    act(() => {
      dispatchTrustedInput(outside);
    });
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
    outside.remove();

    // Input inside composer triggers PromptPalette with replacement span.
    act(() => {
      dispatchTrustedInput(fixture.composer);
    });
    expect(useUiStore.getState().promptPaletteOpen).toBe(true);
    expect(useUiStore.getState().promptPaletteSpan).toEqual({
      start: 6,
      end: 8,
      expectedText: 'Hello //',
    });

    // Disabled promptLibrary ignores // trigger.
    act(() => {
      useUiStore.getState().closePromptPalette();
      seedOverlayDb((db) => {
        db.settings.features.promptLibrary = false;
      });
    });
    act(() => {
      dispatchTrustedInput(fixture.composer);
    });
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
  });

  it('rejects untrusted synthetic click, Ctrl/Cmd+Shift+E, and // input events', () => {
    const fixture = mountComposerFixture({ text: 'Hello //' });
    fixture.setCaretAtEnd();
    render(<ComposerTools />);

    const chip = screen.getByRole('button', { name: 'Polish prompt' });
    fireEvent.click(chip);
    expect(useUiStore.getState().optimizerOpen).toBe(false);
    expect(useUiStore.getState().optimizerAutoRun).toBe(false);

    const untrustedKey = new KeyboardEvent('keydown', {
      key: 'E',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(untrustedKey);
    });
    expect(untrustedKey.defaultPrevented).toBe(false);
    expect(useUiStore.getState().optimizerOpen).toBe(false);
    expect(useUiStore.getState().optimizerAutoRun).toBe(false);

    const untrustedInput = new Event('input', { bubbles: true, cancelable: true });
    act(() => {
      fixture.composer.dispatchEvent(untrustedInput);
    });
    expect(untrustedInput.defaultPrevented).toBe(false);
    expect(useUiStore.getState().promptPaletteOpen).toBe(false);
  });
});
