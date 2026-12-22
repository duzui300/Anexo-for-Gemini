import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { createDefaultDb } from '@/data/defaults';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';

const scrollIntoViewMock = vi.fn();

if (typeof Element !== 'undefined') {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: scrollIntoViewMock,
    writable: true,
    configurable: true,
  });
}

afterEach(() => {
  cleanup();
  scrollIntoViewMock.mockClear();
  useDbStore.setState({ db: createDefaultDb(), hydrated: false, error: null });
  useUiStore.setState(useUiStore.getInitialState(), true);
  useToastStore.setState({ toast: null, undoStack: [] });
});
