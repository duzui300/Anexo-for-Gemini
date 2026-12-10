import { create } from 'zustand';

export interface SideChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface SideChatState {
  conversationId: string | null;
  messages: SideChatMessage[];
  setConversationId: (id: string | null) => void;
  add: (message: SideChatMessage) => void;
  clear: () => void;
}

export const useSideChatStore = create<SideChatState>((set) => ({
  conversationId: null,
  messages: [],
  setConversationId: (id) =>
    set((state) =>
      state.conversationId === id ? state : { conversationId: id, messages: [] },
    ),
  add: (message) => set((state) => ({ messages: [...state.messages, message] })),
  clear: () => set({ messages: [] }),
}));
