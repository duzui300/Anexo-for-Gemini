import DOMPurify from 'dompurify';
import { downloadBlob } from '@/data/import-export';
import { request } from '@/platform/messaging';
import type { ExportJob } from '@/types/messages';

export const DOWNLOAD_CLOSE_DELAY_MS = 1200;

export interface ExportRunnerDependencies {
  win?: Window;
  doc?: Document;
  claimJob?: (token: string) => Promise<ExportJob | null>;
  triggerDownload?: (filename: string, data: string | Uint8Array, mime: string) => void;
  closeDelayMs?: number;
}

export type ExportRunnerResult =
  | { ok: true; kind: 'download'; filename: string }
  | { ok: true; kind: 'print' }
  | { ok: false; reason: 'missing_token' | 'claim_failed' | 'not_found' | 'print_failed' };

export function extractTokenFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const token = params.get('token')?.trim() ?? '';
  return token.length > 0 ? token : null;
}

function setStatus(doc: Document, message: string, isError = false): void {
  const main = doc.createElement('main');
  main.id = 'anexo-export-status';
  main.setAttribute('role', isError ? 'alert' : 'status');
  main.textContent = message;
  doc.body.replaceChildren(main);
}

function removeInjectedStyles(doc: Document): void {
  for (const node of Array.from(doc.head.querySelectorAll('style[data-anexo-export-style]'))) {
    node.remove();
  }
}

export function renderPrintDocument(doc: Document, html: string, title?: string): void {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(html, 'text/html');

  const resolvedTitle = title?.trim() || parsed.title?.trim() || 'Anexo Export';
  doc.title = resolvedTitle;

  removeInjectedStyles(doc);
  for (const sourceStyle of Array.from(parsed.querySelectorAll('style'))) {
    const css = sourceStyle.textContent ?? '';
    if (!css.trim()) continue;
    const styleEl = doc.createElement('style');
    styleEl.setAttribute('data-anexo-export-style', 'true');
    styleEl.textContent = css;
    doc.head.appendChild(styleEl);
  }

  const fragment = DOMPurify.sanitize(parsed.body?.innerHTML ?? '', {
    USE_PROFILES: { html: true },
    RETURN_DOM_FRAGMENT: true,
  });
  if (fragment) {
    doc.body.replaceChildren(fragment);
  } else {
    doc.body.replaceChildren();
  }
}

function waitForPaint(win: Window): Promise<void> {
  if (typeof win.requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      win.requestAnimationFrame(() => resolve());
    });
  }
  return Promise.resolve();
}

export async function runExportRunner(
  deps: ExportRunnerDependencies = {},
): Promise<ExportRunnerResult> {
  const win = deps.win ?? window;
  const doc = deps.doc ?? document;
  const claimJob =
    deps.claimJob ??
    ((token: string) => request<ExportJob | null>({ type: 'export:claim', token }));
  const triggerDownload = deps.triggerDownload ?? downloadBlob;
  const closeDelayMs = deps.closeDelayMs ?? DOWNLOAD_CLOSE_DELAY_MS;

  const token = extractTokenFromHash(win.location.hash);
  if (win.location.hash) {
    try {
      win.history.replaceState(null, '', `${win.location.pathname}${win.location.search}`);
    } catch {
      // Ignore history errors in restricted contexts.
    }
  }

  if (!token) {
    setStatus(doc, 'Missing export token.', true);
    return { ok: false, reason: 'missing_token' };
  }

  let job: ExportJob | null;
  try {
    job = await claimJob(token);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(doc, `Could not load export job: ${message}`, true);
    return { ok: false, reason: 'claim_failed' };
  }

  if (!job) {
    setStatus(doc, 'This export link has expired or was already used.', true);
    return { ok: false, reason: 'not_found' };
  }

  if (job.kind === 'download') {
    setStatus(doc, `Downloading ${job.filename}…`);
    triggerDownload(job.filename, job.content, job.mime);
    win.setTimeout(() => {
      win.close();
    }, closeDelayMs);
    return { ok: true, kind: 'download', filename: job.filename };
  }

  renderPrintDocument(doc, job.html, job.title);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    win.removeEventListener('afterprint', cleanup);
    doc.body.replaceChildren();
    removeInjectedStyles(doc);
    win.close();
  };

  win.addEventListener('afterprint', cleanup, { once: true });
  await waitForPaint(win);

  try {
    win.focus?.();
    win.print();
  } catch (error) {
    win.removeEventListener('afterprint', cleanup);
    const message = error instanceof Error ? error.message : String(error);
    setStatus(doc, `Could not open print dialog: ${message}`, true);
    return { ok: false, reason: 'print_failed' };
  }

  return { ok: true, kind: 'print' };
}
