import { CommandCenter } from '@/features/command-center/CommandCenter';
import { useUiStore } from '@/stores/ui-store';
import { CommandPalette, CommandPaletteShortcut } from './CommandPalette';
import { ComposerTools } from './ComposerTools';
import { OptimizerDialog } from './OptimizerDialog';
import { PromptPalette } from './PromptPalette';
import { PromptVariableModal } from './PromptVariableModal';
import { SelectionActions } from './SelectionActions';
import { SessionBoard } from './SessionBoard';
import { ToastHost } from './ToastHost';

export function OverlayApp() {
  const commandCenterOpen = useUiStore((state) => state.commandCenterOpen);
  const closeCommandCenter = useUiStore((state) => state.closeCommandCenter);
  const boardOpen = useUiStore((state) => state.boardOpen);
  const closeBoard = useUiStore((state) => state.closeBoard);
  const paletteOpen = useUiStore((state) => state.paletteOpen);

  return (
    <>
      <CommandPaletteShortcut />
      <SelectionActions />
      <ComposerTools />
      {commandCenterOpen ? <CommandCenter onClose={closeCommandCenter} /> : null}
      {boardOpen ? <SessionBoard onClose={closeBoard} /> : null}
      <OptimizerDialog />
      <PromptPalette />
      {paletteOpen ? <CommandPalette /> : null}
      <PromptVariableModal />
      <ToastHost />
    </>
  );
}
