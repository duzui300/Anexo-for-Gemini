import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { createDefaultDb } from '../../src/data/defaults';
import type { UiSettings } from '../../src/data/schema';
import type { ConversationDetail } from '../../src/types/conversation';

const mocks = vi.hoisted(() => ({
  conversationId: 'conv-1' as string | null,
  detail: null as ConversationDetail | null,
  updateSettings: vi.fn(async (_patch: { ui?: Partial<UiSettings> }) => undefined),
}));

vi.mock('@/gemini/use-current-conversation', () => ({
  useCurrentConversationId: () => mocks.conversationId,
}));

vi.mock('@/features/conversations/hooks', () => ({
  useConversationDetail: () => ({
    data: mocks.detail,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: mocks.updateSettings,
  dispatchAndCommit: vi.fn(async () => ({})),
}));

vi.mock('@/app/rail/jump', () => ({
  jumpToMessage: vi.fn(async () => {}),
}));

import { RailApp } from '../../src/app/rail/App';
import { registerShadowRoot, unregisterShadowRoot } from '../../src/app/surface-host';
import { t } from '../../src/i18n';
import { useDbStore } from '../../src/stores/db-store';

function seedRail(ui: Partial<UiSettings> = {}): void {
  const db = createDefaultDb(1000);
  db.settings.features.rightRail = true;
  db.settings.features.minimap = true;
  db.settings.features.bookmarks = true;
  db.settings.features.notes = true;
  db.settings.features.followUps = 'heuristic';
  db.settings.ui = { ...db.settings.ui, ...ui };
  useDbStore.setState({ db, hydrated: true, error: null });
}

beforeEach(() => {
  mocks.conversationId = 'conv-1';
  mocks.detail = {
    id: 'conv-1',
    title: 'Test Conversation',
    createTime: null,
    updateTime: null,
    messages: [
      { id: 'm1', role: 'user', text: 'First prompt', hasCode: false, createTime: null },
      { id: 'm2', role: 'assistant', text: 'First reply', hasCode: false, createTime: null },
    ],
  };
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockImplementation(async (patch) => {
    if (patch.ui) {
      const current = useDbStore.getState().db;
      useDbStore.setState({
        db: {
          ...current,
          settings: {
            ...current.settings,
            ui: { ...current.settings.ui, ...patch.ui },
          },
        },
      });
    }
    return undefined;
  });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('RailApp WAI-ARIA tablist and focus management', () => {
  it('uses roving tabIndex with a single tab stop when closed and navigates vertically with wrap + Home/End', () => {
    seedRail({ railOpen: false, railTab: 'minimap' });
    const host = document.createElement('div');
    document.body.append(host);

    render(<RailApp host={host} />);

    const tablist = screen.getByRole('tablist', { name: 'Anexo tools' });
    expect(tablist).toHaveAttribute('aria-orientation', 'vertical');

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    for (const tab of tabs.slice(1)) {
      expect(tab).toHaveAttribute('tabindex', '-1');
    }

    act(() => {
      tabs[0]!.focus();
    });
    // Perpendicular arrow keys do not move focus in vertical mode
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[0]);

    // ArrowDown moves to second tab and updates roving tabIndex
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1]).toHaveAttribute('tabindex', '0');
    expect(tabs[0]).toHaveAttribute('tabindex', '-1');

    // End moves to last tab; ArrowDown wraps to first tab
    fireEvent.keyDown(tabs[1]!, { key: 'End' });
    expect(document.activeElement).toBe(tabs[4]);
    fireEvent.keyDown(tabs[4]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tabs[0]);

    // ArrowUp wraps to last tab; Home returns to first tab
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tabs[4]);
    fireEvent.keyDown(tabs[4]!, { key: 'Home' });
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('navigates horizontally with wrap + Home/End when open and wires aria-controls/role="tabpanel"/aria-labelledby', () => {
    seedRail({ railOpen: true, railTab: 'notes' });
    const host = document.createElement('div');
    document.body.append(host);

    render(<RailApp host={host} />);

    const tablist = screen.getByRole('tablist', { name: 'Anexo tools' });
    expect(tablist).toHaveAttribute('aria-orientation', 'horizontal');

    const tabs = screen.getAllByRole('tab');
    const notesTab = screen.getByRole('tab', { name: t('rail.notes') });
    const panel = screen.getByRole('tabpanel');

    expect(notesTab).toHaveAttribute('tabindex', '0');
    expect(notesTab).toHaveAttribute('aria-selected', 'true');
    for (const tab of tabs) {
      expect(tab).toHaveAttribute('aria-controls', panel.id);
      if (tab !== notesTab) {
        expect(tab).toHaveAttribute('tabindex', '-1');
      }
    }
    expect(panel).toHaveAttribute('aria-labelledby', notesTab.id);

    act(() => {
      notesTab.focus();
    });
    // Perpendicular arrow keys do not move focus in horizontal mode
    fireEvent.keyDown(notesTab, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(notesTab);

    // ArrowRight moves to next tab
    fireEvent.keyDown(notesTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[3]);

    // End -> ArrowRight wraps to first tab
    fireEvent.keyDown(tabs[3]!, { key: 'End' });
    expect(document.activeElement).toBe(tabs[4]);
    fireEvent.keyDown(tabs[4]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[0]);

    // ArrowLeft wraps to last tab; Home moves to first tab
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tabs[4]);
    fireEvent.keyDown(tabs[4]!, { key: 'Home' });
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('closes on Escape inside a ShadowRoot and returns DOM focus to the active whisker tab', () => {
    seedRail({ railOpen: true, railTab: 'minimap' });
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const mount = document.createElement('div');
    shadow.append(mount);
    const reactRoot = createRoot(mount);

    act(() => {
      reactRoot.render(<RailApp host={host} />);
    });

    const filterInput = shadow.querySelector<HTMLInputElement>('input');
    const minimapTab = shadow.querySelector<HTMLButtonElement>('#ax-rail-tab-minimap');
    expect(filterInput).not.toBeNull();
    expect(minimapTab).not.toBeNull();

    act(() => {
      filterInput!.focus();
    });
    expect(shadow.activeElement).toBe(filterInput);

    // IME composing Escape must be ignored
    act(() => {
      filterInput!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          composed: true,
          isComposing: true,
        }),
      );
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Pre-prevented Escape from a nested control must be ignored
    const preventNested = (event: Event) => event.preventDefault();
    filterInput!.addEventListener('keydown', preventNested, { once: true });
    act(() => {
      filterInput!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Normal Escape closes the rail and moves ShadowRoot focus to the active whisker tab
    act(() => {
      filterInput!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    });

    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });
    expect(shadow.activeElement).toBe(minimapTab);
    expect(shadow.querySelector('[role="tabpanel"]')).toBeNull();

    act(() => {
      reactRoot.unmount();
    });
  });

  it('ignores Escape when focus is outside the rail host', () => {
    seedRail({ railOpen: true, railTab: 'minimap' });
    const host = document.createElement('div');
    const outsideButton = document.createElement('button');
    document.body.append(outsideButton, host);

    render(<RailApp host={host} />);

    outsideButton.focus();
    fireEvent.keyDown(outsideButton, { key: 'Escape' });

    expect(mocks.updateSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();
  });

  it('returns focus to the active whisker tab when the header close button is activated', () => {
    seedRail({ railOpen: true, railTab: 'bookmarks' });
    const host = document.createElement('div');
    document.body.append(host);

    render(<RailApp host={host} />);

    const closeButton = screen.getByRole('button', { name: t('rail.close') });
    const bookmarksTab = screen.getByRole('tab', { name: t('rail.bookmarks') });

    closeButton.focus();
    fireEvent.click(closeButton);

    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });
    expect(document.activeElement).toBe(bookmarksTab);
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
  });

  it('closes on outside pointerdown without stealing focus back to the whisker bar', () => {
    seedRail({ railOpen: true, railTab: 'minimap' });
    const host = document.createElement('div');
    const outsideButton = document.createElement('button');
    document.body.append(outsideButton, host);

    render(<RailApp host={host} />);

    outsideButton.focus();
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.defineProperty(pointerDown, 'button', { value: 0 });
    act(() => {
      outsideButton.dispatchEvent(pointerDown);
    });

    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });
    expect(document.activeElement).toBe(outsideButton);
  });

  it('closes on Escape inside a registered closed ShadowRoot and restores focus to the active whisker tab', () => {
    seedRail({ railOpen: true, railTab: 'minimap' });
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    registerShadowRoot(host, shadow);
    const mount = document.createElement('div');
    shadow.append(mount);
    const reactRoot = createRoot(mount);

    expect(host.shadowRoot).toBeNull();

    act(() => {
      reactRoot.render(<RailApp host={host} shadow={shadow} />);
    });

    const filterInput = shadow.querySelector<HTMLInputElement>('input');
    const minimapTab = shadow.querySelector<HTMLButtonElement>('#ax-rail-tab-minimap');
    expect(filterInput).not.toBeNull();
    expect(minimapTab).not.toBeNull();

    act(() => {
      filterInput!.focus();
    });
    expect(shadow.activeElement).toBe(filterInput);

    act(() => {
      filterInput!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    });

    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });
    expect(shadow.activeElement).toBe(minimapTab);
    expect(shadow.querySelector('[role="tabpanel"]')).toBeNull();

    act(() => {
      reactRoot.unmount();
    });
    unregisterShadowRoot(host);
  });

  it('keeps the rail open on closed-shadow selection actions clicks and closes on other overlay/outside clicks', () => {
    seedRail({ railOpen: true, railTab: 'minimap' });
    const railHost = document.createElement('div');
    railHost.id = 'anexo-rail-host';
    const overlayHost = document.createElement('div');
    overlayHost.id = 'anexo-overlay-host';
    const outsideButton = document.createElement('button');
    document.body.append(railHost, overlayHost, outsideButton);

    const railShadow = railHost.attachShadow({ mode: 'closed' });
    registerShadowRoot(railHost, railShadow);
    const overlayShadow = overlayHost.attachShadow({ mode: 'closed' });
    registerShadowRoot(overlayHost, overlayShadow);

    const selectionWrap = document.createElement('div');
    selectionWrap.className = 'ax-selection-actions';
    const selectionBtn = document.createElement('button');
    selectionWrap.append(selectionBtn);
    const otherOverlayBtn = document.createElement('button');
    overlayShadow.append(selectionWrap, otherOverlayBtn);

    const mount = document.createElement('div');
    railShadow.append(mount);
    const reactRoot = createRoot(mount);

    act(() => {
      reactRoot.render(<RailApp host={railHost} shadow={railShadow} />);
    });

    const makePointerDown = () => {
      const event = new Event('pointerdown', {
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      Object.defineProperty(event, 'button', { value: 0 });
      return event;
    };

    // Clicking inside closed-shadow .ax-selection-actions must not close the rail.
    act(() => {
      selectionBtn.dispatchEvent(makePointerDown());
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Clicking inside the closed rail shadow root must not close the rail.
    const railPanel = railShadow.querySelector<HTMLElement>('[role="tabpanel"]')!;
    act(() => {
      railPanel.dispatchEvent(makePointerDown());
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();

    // Clicking a non-selection-actions element inside the closed overlay shadow root closes the rail.
    act(() => {
      otherOverlayBtn.dispatchEvent(makePointerDown());
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith({ ui: { railOpen: false } });

    act(() => {
      reactRoot.unmount();
    });
    unregisterShadowRoot(railHost);
    unregisterShadowRoot(overlayHost);
  });
});
