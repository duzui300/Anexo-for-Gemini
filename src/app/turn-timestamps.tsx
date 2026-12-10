import { useEffect, useMemo } from 'react';
import { createDebouncedObserver } from '@/chatgpt/observers';
import {
  applyTurnTimestamps,
  formatTurnTime,
  removeTurnTimestamps,
} from '@/chatgpt/turn-timestamps';
import { useCurrentConversationId } from '@/chatgpt/use-current-conversation';
import { useConversationDetail } from '@/features/conversations/hooks';
import { getLocale } from '@/i18n';
import { useSettings } from '@/stores/db-store';

/**
 * Inline timestamps for rendered turns. The conversation detail provides the
 * times; a debounced observer re-applies the labels after ChatGPT rerenders or
 * virtualizes a turn. Only rendered nodes are touched, and the extension's own
 * mutations are idempotent.
 */
export function TurnTimestamps() {
  const settings = useSettings();
  const enabled = settings.features.timestamps;
  const conversationId = useCurrentConversationId();
  const detail = useConversationDetail(enabled ? conversationId : null);

  const messages = useMemo(
    () =>
      (detail.data?.messages ?? []).filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      ),
    [detail.data],
  );

  useEffect(() => {
    if (!enabled) {
      removeTurnTimestamps(document);
      return;
    }

    const apply = () => {
      applyTurnTimestamps(document, messages, (createTime) =>
        formatTurnTime(createTime, Date.now(), getLocale() === 'zh-CN' ? 'zh-CN' : 'en-US'),
      );
    };
    const observer = createDebouncedObserver(document.body, apply, { debounceMs: 250 });

    apply();
    observer.start();
    return () => {
      observer.stop();
      removeTurnTimestamps(document);
    };
  }, [enabled, messages, settings.locale]);

  return null;
}
