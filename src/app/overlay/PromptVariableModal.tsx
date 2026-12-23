import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Sparkles, X } from 'lucide-react';
import { parsePromptVariables, substitutePromptVariables } from '@/domain/prompt-variables';
import { commitPromptText } from '@/features/prompts/insert-prompt';
import { t } from '@/i18n';
import { useUiStore, type PromptVariableRequest } from '@/stores/ui-store';
import { useDialogFocus } from '@/ui/use-dialog-focus';

function PromptVariableModalInner({
  request,
  onClose,
}: {
  request: PromptVariableRequest;
  onClose: () => void;
}) {
  const variables = useMemo(
    () => parsePromptVariables(request.prompt.content),
    [request.prompt.content],
  );
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const variable of variables) {
      initial[variable.name] = variable.defaultValue;
    }
    return initial;
  });
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  const focusLayer = useDialogFocus(dialogRef, onClose, firstInputRef);

  const resolved = useMemo(
    () => substitutePromptVariables(request.prompt.content, values),
    [request.prompt.content, values],
  );

  const submit = () => {
    setNotice(null);
    if (commitPromptText(resolved, request.span)) {
      focusLayer.skipNextRestore();
      request.onInserted?.();
      onClose();
      return;
    }
    setNotice(t('palette.noComposer'));
  };

  const onFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div
      className="ax-backdrop ax-var-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ax-var-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('prompts.variablesTitle')}
        onKeyDown={onKeyDown}
      >
        <div className="ax-var-modal__header">
          <Sparkles size={16} />
          <div className="ax-var-modal__heading">
            <strong>{request.prompt.label}</strong>
            <span>{t('prompts.variablesTitle')}</span>
          </div>
          <button
            type="button"
            className="ax-icon-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form className="ax-var-modal__form" onSubmit={onFormSubmit}>
          <div className="ax-var-modal__fields">
            {variables.map((variable, index) => (
              <label key={variable.name} className="ax-field">
                <span>{variable.name}</span>
                <input
                  ref={index === 0 ? firstInputRef : undefined}
                  className="ax-input"
                  value={values[variable.name] ?? ''}
                  placeholder={
                    variable.defaultValue ||
                    t('prompts.variablesPlaceholder', { name: variable.name })
                  }
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [variable.name]: event.target.value,
                    }))
                  }
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      submit();
                    }
                  }}
                />
              </label>
            ))}
          </div>

          <div className="ax-var-modal__preview-block">
            <span className="ax-var-modal__preview-label">{t('prompts.variablesPreview')}</span>
            <pre className="ax-var-modal__preview" aria-live="polite">
              {resolved}
            </pre>
          </div>

          {notice ? <div className="ax-error">{notice}</div> : null}

          <div className="ax-var-modal__footer">
            <span className="ax-var-modal__hint">{t('prompts.variablesHint')}</span>
            <span className="ax-spacer" />
            <button type="button" className="ax-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ax-btn ax-btn--primary">
              {t('prompts.insert')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function PromptVariableModal() {
  const request = useUiStore((state) => state.promptVariableRequest);
  const close = useUiStore((state) => state.closePromptVariableModal);

  if (!request) return null;
  return (
    <PromptVariableModalInner
      key={`${request.prompt.id}:${request.prompt.updatedAt}`}
      request={request}
      onClose={close}
    />
  );
}
