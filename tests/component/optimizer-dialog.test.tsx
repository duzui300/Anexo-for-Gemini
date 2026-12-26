import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OptimizerDialog } from '@/app/overlay/OptimizerDialog';
import { useUiStore } from '@/stores/ui-store';
import {
  aiStreamController,
  dispatchTrustedKeyDown,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

const mocks = vi.hoisted(() => ({
  getComposerText: vi.fn(() => ''),
  setComposerText: vi.fn(() => true),
  getConversationContextForChat: vi.fn(async () => [
    { role: 'user' as const, content: 'Previous question' },
    { role: 'assistant' as const, content: 'Previous answer' },
  ]),
  request: vi.fn(async () => true),
}));

vi.mock('@/ai/use-ai-stream', async () => {
  const { useAiStreamMock } = await import('./helpers/ai-stream');
  return { useAiStream: useAiStreamMock };
});

vi.mock('@/gemini/composer', () => ({
  getComposerText: mocks.getComposerText,
  setComposerText: mocks.setComposerText,
}));

vi.mock('@/gemini/context', () => ({
  getConversationContextForChat: mocks.getConversationContextForChat,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

beforeEach(() => {
  seedOverlayDb();
  aiStreamController.resetAll();
  mocks.getComposerText.mockReset().mockReturnValue('');
  mocks.setComposerText.mockReset().mockReturnValue(true);
  mocks.getConversationContextForChat.mockReset().mockResolvedValue([
    { role: 'user', content: 'Previous question' },
    { role: 'assistant', content: 'Previous answer' },
  ]);
  mocks.request.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  resetOverlayStores();
  aiStreamController.resetAll();
  resetDomFixtures();
  vi.clearAllMocks();
});

describe('OptimizerDialog', () => {
  it('renders nothing when optimizerOpen is false', () => {
    render(<OptimizerDialog />);
    expect(screen.queryByRole('dialog', { name: 'Polish your prompt' })).not.toBeInTheDocument();
  });

  it('stays idle when opened without trusted autoRun and runs only after explicit Regenerate click', async () => {
    useUiStore.getState().openOptimizer('Idle prompt');
    render(<OptimizerDialog />);

    expect(screen.getByRole('dialog', { name: 'Polish your prompt' })).toBeInTheDocument();
    expect(mocks.getConversationContextForChat).not.toHaveBeenCalled();
    expect(aiStreamController.start).not.toHaveBeenCalled();

    // Untrusted Escape does not close the dialog.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().optimizerOpen).toBe(true);

    const regenerate = screen.getByRole('button', { name: 'Regenerate' });
    expect(regenerate).toBeEnabled();
    fireEvent.click(regenerate);

    await waitFor(() => {
      expect(mocks.getConversationContextForChat).toHaveBeenCalledWith(4_000);
      expect(aiStreamController.start).toHaveBeenCalledWith({
        kind: 'optimizer',
        input: 'Idle prompt',
        context: [
          { role: 'user', content: 'Previous question' },
          { role: 'assistant', content: 'Previous answer' },
        ],
      });
    });
  });

  it('auto-runs streaming with conversation context, strips <enhanced> tags while streaming, and extracts final output', async () => {
    useUiStore.getState().openOptimizer('Make this clearer', { autoRun: true });
    render(<OptimizerDialog />);

    expect(screen.getByRole('dialog', { name: 'Polish your prompt' })).toBeInTheDocument();

    await waitFor(() => {
      expect(mocks.getConversationContextForChat).toHaveBeenCalledWith(4_000);
      expect(aiStreamController.start).toHaveBeenCalledWith({
        kind: 'optimizer',
        input: 'Make this clearer',
        context: [
          { role: 'user', content: 'Previous question' },
          { role: 'assistant', content: 'Previous answer' },
        ],
      });
    });

    expect(screen.getByText('Rewriting…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use prompt' })).toBeDisabled();

    act(() => {
      aiStreamController.emitChunk('<enhanced>Partial rewrite');
    });
    expect(screen.getByText('Partial rewrite')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use prompt' })).toBeDisabled();

    act(() => {
      aiStreamController.finish(
        'Intro\n<enhanced>```markdown\nFinal polished prompt\n```</enhanced>',
      );
    });
    expect(screen.getByText('Final polished prompt')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use prompt' })).toBeEnabled();
  });

  it('falls back to getComposerText when initial input is blank and shows empty state when both are empty', () => {
    mocks.getComposerText.mockReturnValue('');
    useUiStore.getState().openOptimizer('   ', { autoRun: true });
    render(<OptimizerDialog />);

    expect(screen.getByText('Type a prompt in the composer first.')).toBeInTheDocument();
    expect(aiStreamController.start).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDisabled();
  });

  it('applies enhanced output to composer and closes dialog, or stays open if setComposerText fails', async () => {
    useUiStore.getState().openOptimizer('Initial draft', { autoRun: true });
    render(<OptimizerDialog />);

    await waitFor(() => {
      expect(aiStreamController.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      aiStreamController.finish('<enhanced>Improved draft</enhanced>');
    });

    mocks.setComposerText.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Use prompt' }));
    expect(mocks.setComposerText).toHaveBeenCalledWith('Improved draft');
    expect(useUiStore.getState().optimizerOpen).toBe(true);

    mocks.setComposerText.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Use prompt' }));
    expect(aiStreamController.cancel).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().optimizerOpen).toBe(false);
  });

  it('regenerates with edited textarea text', async () => {
    useUiStore.getState().openOptimizer('First prompt', { autoRun: true });
    render(<OptimizerDialog />);

    await waitFor(() => {
      expect(aiStreamController.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      aiStreamController.finish('<enhanced>First result</enhanced>');
    });

    const textarea = screen.getByLabelText('Original prompt');
    fireEvent.change(textarea, { target: { value: 'Edited prompt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    await waitFor(() => {
      expect(aiStreamController.start).toHaveBeenCalledTimes(2);
      expect(aiStreamController.start).toHaveBeenLastCalledWith({
        kind: 'optimizer',
        input: 'Edited prompt',
        context: [
          { role: 'user', content: 'Previous question' },
          { role: 'assistant', content: 'Previous answer' },
        ],
      });
    });
  });

  it('renders Open AI settings button for not_configured and host_permission_required errors only', async () => {
    useUiStore.getState().openOptimizer('Test error handling', { autoRun: true });
    render(<OptimizerDialog />);

    await waitFor(() => {
      expect(aiStreamController.start).toHaveBeenCalledTimes(1);
    });

    act(() => {
      aiStreamController.fail('not_configured', 'No provider configured');
    });
    expect(screen.getByText('No provider configured')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open AI settings' }));
    expect(mocks.request).toHaveBeenCalledWith({ type: 'ui:openOptions' });

    act(() => {
      aiStreamController.fail('host_permission_required', 'Grant host access');
    });
    expect(screen.getByText('Grant host access')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open AI settings' })).toBeInTheDocument();

    act(() => {
      aiStreamController.fail('rate_limited', 'Too many requests');
    });
    expect(screen.getByText('Too many requests')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open AI settings' })).not.toBeInTheDocument();
  });

  it('closes and cancels stream on backdrop click, Escape key, and header close button', async () => {
    useUiStore.getState().openOptimizer('Close via backdrop', { autoRun: true });
    render(<OptimizerDialog />);
    await waitFor(() => expect(aiStreamController.start).toHaveBeenCalledTimes(1));

    const backdrop = document.querySelector<HTMLElement>('.ax-optimizer-backdrop')!;
    fireEvent.mouseDown(backdrop);
    expect(aiStreamController.cancel).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().optimizerOpen).toBe(false);

    act(() => {
      useUiStore.getState().openOptimizer('Close via Escape', { autoRun: true });
    });
    await waitFor(() => expect(aiStreamController.start).toHaveBeenCalledTimes(2));

    dispatchTrustedKeyDown(window, { key: 'Escape' });
    expect(aiStreamController.cancel).toHaveBeenCalledTimes(2);
    expect(useUiStore.getState().optimizerOpen).toBe(false);

    act(() => {
      useUiStore.getState().openOptimizer('Close via X', { autoRun: true });
    });
    await waitFor(() => expect(aiStreamController.start).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(aiStreamController.cancel).toHaveBeenCalledTimes(3);
    expect(useUiStore.getState().optimizerOpen).toBe(false);

    // Cancel button closes the dialog (calls onClose directly in current implementation).
    act(() => {
      useUiStore.getState().openOptimizer('Close via Cancel', { autoRun: true });
    });
    await waitFor(() => expect(aiStreamController.start).toHaveBeenCalledTimes(4));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(useUiStore.getState().optimizerOpen).toBe(false);
  });
});
