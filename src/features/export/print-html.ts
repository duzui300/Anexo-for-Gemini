export class PrintBlockedError extends Error {
  constructor(message = 'Print dialog was blocked or unavailable.') {
    super(message);
    this.name = 'PrintBlockedError';
  }
}

export interface PrintHtmlOptions {
  /** Fallback delay in ms after print() returns to remove the hidden iframe if afterprint does not fire. */
  cleanupDelayMs?: number;
  /** Maximum time in ms to wait for a blob-backed iframe to load. */
  loadTimeoutMs?: number;
}

function waitForIframeLoad(iframe: HTMLIFrameElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new PrintBlockedError('Timed out while preparing the print preview.'));
    }, timeoutMs);

    const onLoad = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      cleanup();
      reject(new PrintBlockedError('Could not load the print document.'));
    };

    const cleanup = () => {
      window.clearTimeout(timer);
      iframe.removeEventListener('load', onLoad);
      iframe.removeEventListener('error', onError);
    };

    iframe.addEventListener('load', onLoad, { once: true });
    iframe.addEventListener('error', onError, { once: true });
  });
}

/**
 * Renders a self-contained HTML document inside a hidden iframe without inline
 * script execution, triggers the browser print dialog, and cleans up the frame.
 */
export async function printHtmlDocument(
  html: string,
  options: PrintHtmlOptions = {},
): Promise<void> {
  const cleanupDelayMs = options.cleanupDelayMs ?? 1000;
  const loadTimeoutMs = options.loadTimeoutMs ?? 5000;

  if (typeof document === 'undefined' || !document.body) {
    throw new PrintBlockedError('Document body is unavailable for printing.');
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin allow-modals');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.left = '-9999px';
  iframe.style.top = '0';

  let blobUrl: string | null = null;
  let cleaned = false;
  let fallbackTimer: number | null = null;
  let boundPrintWindow: Window | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (boundPrintWindow) {
      try {
        boundPrintWindow.removeEventListener('afterprint', cleanup);
      } catch {
        // Ignore cross-context teardown errors.
      }
      boundPrintWindow = null;
    }
    window.removeEventListener('afterprint', cleanup);
    iframe.remove();
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
  };

  try {
    document.body.appendChild(iframe);

    let populated = false;
    const frameDoc = iframe.contentDocument;
    if (frameDoc) {
      try {
        frameDoc.open();
        frameDoc.write(html);
        frameDoc.close();
        populated = true;
      } catch {
        // Pages enforcing Trusted Types may reject document.write; fall back to a blob URL.
        populated = false;
      }
    }

    if (!populated) {
      if (typeof URL.createObjectURL !== 'function') {
        throw new PrintBlockedError('Browser cannot create a print document.');
      }
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      blobUrl = URL.createObjectURL(blob);
      const loaded = waitForIframeLoad(iframe, loadTimeoutMs);
      iframe.src = blobUrl;
      await loaded;
    }

    const printWindow = iframe.contentWindow;
    if (!printWindow || typeof printWindow.print !== 'function') {
      throw new PrintBlockedError('Browser print interface is unavailable.');
    }

    boundPrintWindow = printWindow;
    printWindow.addEventListener('afterprint', cleanup, { once: true });
    window.addEventListener('afterprint', cleanup, { once: true });

    try {
      printWindow.focus();
      printWindow.print();
    } catch (error) {
      throw new PrintBlockedError(
        error instanceof Error ? error.message : 'Browser blocked the print dialog.',
      );
    }

    fallbackTimer = window.setTimeout(cleanup, cleanupDelayMs);
  } catch (error) {
    cleanup();
    if (error instanceof PrintBlockedError) throw error;
    throw new PrintBlockedError(
      error instanceof Error ? error.message : 'Could not open the print dialog.',
    );
  }
}
