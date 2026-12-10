import type { Theme } from '@/data/schema';

export type ResolvedTheme = 'light' | 'dark';

export function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme === 'light' || theme === 'dark') return theme;

  if (typeof document === 'undefined') return 'light';
  const root = document.documentElement;
  const body = document.body;
  if (
    root.classList.contains('dark') ||
    root.classList.contains('dark-theme') ||
    body?.classList.contains('dark-theme') ||
    root.dataset.theme === 'dark' ||
    root.getAttribute('data-theme') === 'dark'
  ) {
    return 'dark';
  }
  if (
    root.classList.contains('light') ||
    root.classList.contains('light-theme') ||
    body?.classList.contains('light-theme') ||
    root.dataset.theme === 'light' ||
    root.getAttribute('data-theme') === 'light' ||
    ((body?.classList.contains('theme-host') || document.querySelector('bard-sidenav') !== null) &&
      !body?.classList.contains('dark-theme'))
  ) {
    return 'light';
  }

  if (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function observeTheme(
  theme: Theme,
  onChange: (resolved: ResolvedTheme) => void,
): () => void {
  let last = resolveTheme(theme);
  const emit = () => {
    const next = resolveTheme(theme);
    if (next === last) return;
    last = next;
    onChange(next);
  };

  if (typeof document === 'undefined') return () => {};

  let observedBody: HTMLElement | null = null;
  const bodyObserver = new MutationObserver(emit);
  const observeBody = () => {
    const body = document.body;
    if (!body || body === observedBody) return;
    bodyObserver.disconnect();
    observedBody = body;
    // Gemini toggles `dark-theme` on <body>, not on <html>.
    bodyObserver.observe(body, { attributes: true, attributeFilter: ['class'] });
  };
  observeBody();

  const rootObserver = new MutationObserver(() => {
    // A replaced <body> would otherwise leave us watching a detached node.
    observeBody();
    emit();
  });
  rootObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
    childList: true,
  });

  const media =
    typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  media?.addEventListener('change', emit);

  return () => {
    rootObserver.disconnect();
    bodyObserver.disconnect();
    media?.removeEventListener('change', emit);
  };
}
