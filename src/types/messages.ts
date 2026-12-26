import type { DbCommand } from '@/data/commands';

export interface PendingFolderPayload {
  folderId: string;
  knownIds: string[];
  fromId: string | null;
  account: string;
}

export interface PendingFolderRecord extends PendingFolderPayload {
  at: number;
}

export interface PendingJumpPayload {
  conversationId: string;
  messageId?: string | null;
  messageIndex: number;
  preview: string;
  role?: string | null;
  passageAnchor?: boolean;
}

export interface ExportDownloadPayload {
  filename: string;
  content: string;
  mime: string;
}

export interface ExportPrintPayload {
  html: string;
  title?: string;
}

export type ExportJob =
  | { kind: 'download'; filename: string; content: string; mime: string }
  | { kind: 'print'; html: string; title?: string };

export type RuntimeRequest =
  | { type: 'db:snapshot' }
  | { type: 'db:command'; command: DbCommand }
  | { type: 'ui:openCommandCenter' }
  | { type: 'ui:openOptions' }
  | { type: 'ai:test' }
  | { type: 'export:download'; payload: ExportDownloadPayload }
  | { type: 'export:print'; payload: ExportPrintPayload }
  | { type: 'export:claim'; token: string }
  | { type: 'tabSession:setPendingFolder'; payload: PendingFolderPayload }
  | { type: 'tabSession:peekPendingFolder' }
  | { type: 'tabSession:takePendingFolder'; conversationId: string; account: string }
  | { type: 'tabSession:clearPendingFolder' }
  | { type: 'tabSession:setPendingJump'; payload: PendingJumpPayload }
  | { type: 'tabSession:peekPendingJump' }
  | { type: 'tabSession:takePendingJump'; conversationId?: string }
  | { type: 'tabSession:clearPendingJump' };

export type RuntimeResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface SenderInfo {
  id?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number; url?: string };
}
