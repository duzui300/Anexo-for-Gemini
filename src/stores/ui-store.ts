import { create } from 'zustand';
import type { MessageRole, Prompt } from '@/data/schema';
import type { ComposerReplacementSpan } from '@/gemini/composer';

export type CommandCenterSection = 'general' | 'library' | 'about';

export interface NoteTarget {
  conversationId: string;
  conversationTitle: string | null;
  messageId: string | null;
  messageIndex: number;
  role: MessageRole;
  anchorText: string | null;
}

export interface PromptDraft {
  label: string;
  content: string;
}

export interface PromptVariableRequest {
  prompt: Prompt;
  span?: ComposerReplacementSpan | null;
  onInserted?: () => void;
}

export interface OpenOptimizerOptions {
  autoRun?: boolean;
}

interface UiState {
  commandCenterOpen: boolean;
  commandCenterSection: CommandCenterSection;
  boardOpen: boolean;
  organizerOpen: boolean;
  optimizerOpen: boolean;
  optimizerInput: string;
  optimizerAutoRun: boolean;
  promptPaletteOpen: boolean;
  promptPaletteSpan: ComposerReplacementSpan | null;
  promptVariableRequest: PromptVariableRequest | null;
  paletteOpen: boolean;
  organizerRequest: { folderId: string; nonce: number } | null;
  noteTarget: NoteTarget | null;
  promptDraft: PromptDraft | null;
  setOrganizerOpen: (open: boolean) => void;
  openCommandCenter: (section?: CommandCenterSection) => void;
  closeCommandCenter: () => void;
  openBoard: () => void;
  closeBoard: () => void;
  openOptimizer: (input: string, options?: OpenOptimizerOptions) => void;
  closeOptimizer: () => void;
  openPromptPalette: (span?: ComposerReplacementSpan | null) => void;
  closePromptPalette: () => void;
  openPromptVariableModal: (request: PromptVariableRequest) => void;
  closePromptVariableModal: () => void;
  openPalette: () => void;
  closePalette: () => void;
  requestOrganizer: (folderId?: string) => void;
  openNoteTarget: (target: NoteTarget) => void;
  closeNoteTarget: () => void;
  openPromptDraft: (draft: PromptDraft) => void;
  closePromptDraft: () => void;
}

let organizerRequestNonce = 0;

export const useUiStore = create<UiState>((set) => ({
  commandCenterOpen: false,
  commandCenterSection: 'general',
  boardOpen: false,
  organizerOpen: false,
  optimizerOpen: false,
  optimizerInput: '',
  optimizerAutoRun: false,
  promptPaletteOpen: false,
  promptPaletteSpan: null,
  promptVariableRequest: null,
  paletteOpen: false,
  organizerRequest: null,
  noteTarget: null,
  promptDraft: null,
  openCommandCenter: (section = 'general') =>
    set({ commandCenterOpen: true, commandCenterSection: section, boardOpen: false }),
  closeCommandCenter: () => set({ commandCenterOpen: false, commandCenterSection: 'general' }),
  openBoard: () => set({ boardOpen: true, commandCenterOpen: false }),
  closeBoard: () => set({ boardOpen: false }),
  openOptimizer: (input, options) =>
    set({
      optimizerOpen: true,
      optimizerInput: input,
      optimizerAutoRun: options?.autoRun === true,
    }),
  closeOptimizer: () => set({ optimizerOpen: false, optimizerAutoRun: false }),
  openPromptPalette: (span = null) => set({ promptPaletteOpen: true, promptPaletteSpan: span }),
  closePromptPalette: () => set({ promptPaletteOpen: false, promptPaletteSpan: null }),
  openPromptVariableModal: (request) => set({ promptVariableRequest: request }),
  closePromptVariableModal: () => set({ promptVariableRequest: null }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  setOrganizerOpen: (open) => set({ organizerOpen: open }),
  requestOrganizer: (folderId = 'all') =>
    set({ organizerRequest: { folderId, nonce: (organizerRequestNonce += 1) } }),
  openNoteTarget: (target) => set({ noteTarget: target }),
  closeNoteTarget: () => set({ noteTarget: null }),
  openPromptDraft: (draft) =>
    set({
      promptDraft: draft,
      commandCenterOpen: true,
      commandCenterSection: 'library',
    }),
  closePromptDraft: () => set({ promptDraft: null }),
}));
