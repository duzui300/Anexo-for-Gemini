import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SelectionActions } from '@/app/overlay/SelectionActions';
import type { ConversationDetail } from '@/types/conversation';
import { useUiStore } from '@/stores/ui-store';
import {
  dispatchTrustedKeyDown,
  dispatchTrustedKeyUp,
  dispatchTrustedPointerUp,
  mountMessageFixture,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
  selectTextInNode,
} from './helpers';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-1' as string | null,
  detailData: undefined as ConversationDetail | undefined,
  updateSettings: vi.fn(async () => undefined),
  writeText: vi.fn(async () => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({ data: mocks.detailData }),
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
}));

let originalClipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mocks.writeText },
    writable: true,
    configurable: true,
  });

  mocks.conversationId = 'conv-1';
  mocks.detailData = {
    id: 'conv-1',
    title: 'Architecture Review',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'turn-1:user', role: 'user', text: 'First question', createTime: null },
      { id: 'turn-1:assistant', role: 'assistant', text: 'Detailed answer', createTime: null },
    ],
  };
  mocks.updateSettings.mockReset().mockResolvedValue(undefined);
  mocks.writeText.mockReset().mockResolvedValue(undefined);

  seedOverlayDb((db) => {
    db.settings.features.selectionActions = true;
    db.settings.features.rightRail = true;
    db.settings.features.notes = true;
    db.settings.features.promptLibrary = true;
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

function triggerSelectionDebounce(): void {
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
    vi.advanceTimersByTime(120);
  });
}

describe('SelectionActions', () => {
  it('captures debounced text selection inside a Gemini message and suppresses invalid selections', () => {
    const assistant = mountMessageFixture({
      containerId: 'turn-1',
      role: 'assistant',
      text: 'Detailed answer about caching strategies',
    });
    const outside = document.createElement('p');
    const outsideText = document.createTextNode('Unrelated page text');
    outside.appendChild(outsideText);
    document.body.appendChild(outside);

    render(<SelectionActions />);

    // Selection outside a message node does not open the toolbar.
    selectTextInNode(outsideText, 0, 9);
    triggerSelectionDebounce();
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Selection shorter than 2 characters is ignored.
    selectTextInNode(assistant.textNode, 0, 1);
    triggerSelectionDebounce();
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Zero-sized rect is ignored.
    selectTextInNode(assistant.textNode, 0, 10, { left: 0, top: 0, width: 0, height: 0 });
    triggerSelectionDebounce();
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Valid selection inside message opens toolbar after 120ms debounce.
    selectTextInNode(assistant.textNode, 0, 15, { left: 200, top: 180, width: 120, height: 20 });
    act(() => {
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(119);
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const toolbar = screen.getByRole('toolbar', { name: 'Selection actions' });
    expect(toolbar).toBeInTheDocument();
    expect(toolbar).toHaveStyle({ top: '134px' });

    // Scrolling hides the toolbar.
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Selection near top of viewport flips toolbar below the selection.
    selectTextInNode(assistant.textNode, 0, 15, {
      left: 200,
      top: 20,
      bottom: 40,
      width: 120,
      height: 20,
    });
    triggerSelectionDebounce();
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toHaveStyle({ top: '48px' });

    outside.remove();
  });

  it('suppresses toolbar when feature is disabled or any modal is open', () => {
    const assistant = mountMessageFixture({
      containerId: 'turn-1',
      role: 'assistant',
      text: 'Important architectural decision',
    });
    render(<SelectionActions />);

    selectTextInNode(assistant.textNode, 0, 20);
    triggerSelectionDebounce();
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();

    // Opening a modal suppresses and clears the toolbar.
    act(() => {
      useUiStore.getState().openPalette();
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    act(() => {
      useUiStore.getState().closePalette();
      seedOverlayDb((db) => {
        db.settings.features.selectionActions = false;
      });
    });
    selectTextInNode(assistant.textNode, 0, 20);
    triggerSelectionDebounce();
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();
  });

  it('captures Escape with stopPropagation and clears selection without leaking to bubble listeners', () => {
    const assistant = mountMessageFixture({
      containerId: 'turn-1',
      role: 'assistant',
      text: 'Escape should dismiss only the toolbar',
    });
    render(<SelectionActions />);

    selectTextInNode(assistant.textNode, 0, 13);
    triggerSelectionDebounce();
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();

    const bubbleSpy = vi.fn();
    document.addEventListener('keydown', bubbleSpy);

    // Untrusted Escape does not dismiss toolbar or call preventDefault.
    const untrustedEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.dispatchEvent(untrustedEscape);
    });
    expect(untrustedEscape.defaultPrevented).toBe(false);
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();
    bubbleSpy.mockClear();

    const escapeEvent = dispatchTrustedKeyDown(document, {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });

    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(bubbleSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();
    expect(window.getSelection()?.rangeCount).toBe(0);

    document.removeEventListener('keydown', bubbleSpy);
  });

  it('ignores untrusted pointerup and keyup events while responding to trusted ones', () => {
    const assistant = mountMessageFixture({
      containerId: 'turn-1',
      role: 'assistant',
      text: 'Trusted selection toolbar trigger',
    });
    selectTextInNode(assistant.textNode, 0, 17, { left: 200, top: 180, width: 120, height: 20 });
    vi.runAllTimers();
    render(<SelectionActions />);

    act(() => {
      document.dispatchEvent(new Event('pointerup', { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
      vi.advanceTimersByTime(120);
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    act(() => {
      dispatchTrustedPointerUp(document);
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    act(() => {
      dispatchTrustedKeyUp(document, { key: 'Shift' });
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();
  });

  it('executes Note, Save prompt, and Copy actions and respects feature flags', () => {
    const userMsg = mountMessageFixture({
      containerId: 'turn-1',
      role: 'user',
      text: 'Highlightable user prompt   with extra   spaces',
    });
    const assistantMsg = mountMessageFixture({
      containerId: 'turn-1',
      role: 'assistant',
      text: 'Assistant response passage to annotate',
    });

    render(<SelectionActions />);

    // Note action
    selectTextInNode(assistantMsg.textNode, 0, 18);
    triggerSelectionDebounce();
    fireEvent.click(screen.getByRole('button', { name: 'Note' }));

    expect(useUiStore.getState().noteTarget).toEqual({
      conversationId: 'conv-1',
      conversationTitle: 'Architecture Review',
      messageId: 'turn-1:assistant',
      messageIndex: 1,
      role: 'assistant',
      anchorText: 'Assistant response',
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      ui: { railTab: 'notes', railOpen: true },
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Save prompt action
    selectTextInNode(userMsg.textNode, 0, userMsg.textNode.data.length);
    triggerSelectionDebounce();
    fireEvent.click(screen.getByRole('button', { name: 'Save prompt' }));

    expect(useUiStore.getState().promptDraft).toEqual({
      label: 'Highlightable user prompt with extra spaces',
      content: 'Highlightable user prompt   with extra   spaces',
    });
    expect(useUiStore.getState().commandCenterOpen).toBe(true);
    expect(useUiStore.getState().commandCenterSection).toBe('library');

    act(() => {
      useUiStore.getState().closeCommandCenter();
    });

    // Copy action
    selectTextInNode(assistantMsg.textNode, 0, 18);
    triggerSelectionDebounce();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(mocks.writeText).toHaveBeenCalledWith('Assistant response');
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).not.toBeInTheDocument();

    // Hides Note and Save prompt buttons when their feature flags are off.
    act(() => {
      seedOverlayDb((db) => {
        db.settings.features.selectionActions = true;
        db.settings.features.notes = false;
        db.settings.features.promptLibrary = false;
      });
    });
    selectTextInNode(assistantMsg.textNode, 0, 18);
    triggerSelectionDebounce();
    expect(screen.queryByRole('button', { name: 'Note' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save prompt' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });
});
