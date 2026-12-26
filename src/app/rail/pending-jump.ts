import { request } from '@/platform/messaging';
import type { PendingJumpPayload } from '@/types/messages';

const MAX_PREVIEW_LENGTH = 2_000;

export async function setPendingJump(payload: PendingJumpPayload): Promise<void> {
  try {
    await request<boolean>({
      type: 'tabSession:setPendingJump',
      payload: {
        ...payload,
        preview: payload.preview.slice(0, MAX_PREVIEW_LENGTH),
      },
    });
  } catch {
    // Background session storage may be unavailable; navigation still proceeds.
  }
}

export async function peekPendingJump(): Promise<PendingJumpPayload | null> {
  try {
    return await request<PendingJumpPayload | null>({
      type: 'tabSession:peekPendingJump',
    });
  } catch {
    return null;
  }
}

export async function takePendingJump(conversationId: string): Promise<PendingJumpPayload | null> {
  try {
    return await request<PendingJumpPayload | null>({
      type: 'tabSession:takePendingJump',
      conversationId,
    });
  } catch {
    return null;
  }
}

export async function clearPendingJump(): Promise<void> {
  try {
    await request<boolean>({ type: 'tabSession:clearPendingJump' });
  } catch {
    // Ignore messaging failures.
  }
}
