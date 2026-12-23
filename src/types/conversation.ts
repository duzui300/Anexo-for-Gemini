import type { MessageRole } from '@/data/schema';

export type ConversationRouteKind = 'app' | 'gem' | 'share';

export interface ConversationSummary {
  id: string;
  title: string;
  createTime: number | null;
  updateTime: number | null;
  isArchived: boolean;
  isStarred: boolean;
  gizmoId: string | null;
  /** Route kind (`app`, `gem`, or `share`); absent on legacy cache rows or jslog-only rows. */
  routeKind?: ConversationRouteKind;
  /** Gemini account key (`default`, `u/<n>`, or `b/<n>`); absent on legacy cache rows. */
  account?: string;
}

export interface ConversationMessage {
  id: string;
  role: MessageRole;
  text: string;
  hasCode?: boolean;
  createTime: number | null;
}

export interface ConversationDetail {
  id: string;
  title: string;
  messages: ConversationMessage[];
  createTime: number | null;
  updateTime: number | null;
}

export interface BackendStatus {
  ok: boolean;
  plan: string | null;
}
