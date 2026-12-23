import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OverlayApp } from '@/app/overlay/App';
import { useUiStore } from '@/stores/ui-store';
import { resetDomFixtures, resetOverlayStores, seedOverlayDb } from './helpers';

vi.mock('@/features/command-center/CommandCenter', () => ({
  CommandCenter: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mock-command-center">
      <button type="button" onClick={onClose}>
        Close CommandCenter
      </button>
    </div>
  ),
}));

vi.mock('@/app/overlay/SessionBoard', () => ({
  SessionBoard: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mock-session-board">
      <button type="button" onClick={onClose}>
        Close SessionBoard
      </button>
    </div>
  ),
}));

vi.mock('@/app/overlay/CommandPalette', () => ({
  CommandPalette: () => <div data-testid="mock-command-palette" />,
  CommandPaletteShortcut: () => <div data-testid="mock-command-palette-shortcut" />,
}));

vi.mock('@/app/overlay/SelectionActions', () => ({
  SelectionActions: () => <div data-testid="mock-selection-actions" />,
}));

vi.mock('@/app/overlay/ComposerTools', () => ({
  ComposerTools: () => <div data-testid="mock-composer-tools" />,
}));

vi.mock('@/app/overlay/OptimizerDialog', () => ({
  OptimizerDialog: () => <div data-testid="mock-optimizer-dialog" />,
}));

vi.mock('@/app/overlay/PromptPalette', () => ({
  PromptPalette: () => <div data-testid="mock-prompt-palette" />,
}));

vi.mock('@/app/overlay/PromptVariableModal', () => ({
  PromptVariableModal: () => <div data-testid="mock-prompt-variable-modal" />,
}));

vi.mock('@/app/overlay/ToastHost', () => ({
  ToastHost: () => <div data-testid="mock-toast-host" />,
}));

beforeEach(() => {
  seedOverlayDb();
});

afterEach(() => {
  resetOverlayStores();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('OverlayApp', () => {
  it('mounts always-on global surfaces and hides modal surfaces by default', () => {
    render(<OverlayApp />);

    expect(screen.getByTestId('mock-command-palette-shortcut')).toBeInTheDocument();
    expect(screen.getByTestId('mock-selection-actions')).toBeInTheDocument();
    expect(screen.getByTestId('mock-composer-tools')).toBeInTheDocument();
    expect(screen.getByTestId('mock-optimizer-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('mock-prompt-palette')).toBeInTheDocument();
    expect(screen.getByTestId('mock-prompt-variable-modal')).toBeInTheDocument();
    expect(screen.getByTestId('mock-toast-host')).toBeInTheDocument();

    expect(screen.queryByTestId('mock-command-center')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-session-board')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-command-palette')).not.toBeInTheDocument();
  });

  it('toggles CommandCenter, SessionBoard, and CommandPalette from useUiStore and wires close handlers', () => {
    render(<OverlayApp />);

    act(() => {
      useUiStore.getState().openCommandCenter('library');
    });
    expect(screen.getByTestId('mock-command-center')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-session-board')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Close CommandCenter'));
    expect(useUiStore.getState().commandCenterOpen).toBe(false);
    expect(screen.queryByTestId('mock-command-center')).not.toBeInTheDocument();

    act(() => {
      useUiStore.getState().openBoard();
    });
    expect(screen.getByTestId('mock-session-board')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Close SessionBoard'));
    expect(useUiStore.getState().boardOpen).toBe(false);
    expect(screen.queryByTestId('mock-session-board')).not.toBeInTheDocument();

    act(() => {
      useUiStore.getState().openPalette();
    });
    expect(screen.getByTestId('mock-command-palette')).toBeInTheDocument();

    act(() => {
      useUiStore.getState().closePalette();
    });
    expect(screen.queryByTestId('mock-command-palette')).not.toBeInTheDocument();
  });
});
