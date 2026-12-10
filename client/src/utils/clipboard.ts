export interface ClipboardToastEvent {
  id: number;
  message: string;
  success: boolean;
}

type ToastListener = (event: ClipboardToastEvent) => void;
const toastListeners = new Set<ToastListener>();
let nextToastId = 1;

function emitClipboardToast(message: string, success: boolean): void {
  const event: ClipboardToastEvent = {
    id: nextToastId++,
    message,
    success,
  };
  for (const listener of toastListeners) {
    listener(event);
  }
}

export function subscribeClipboardToasts(listener: ToastListener): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

/**
 * Copies text safely across both HTTPS secure contexts and plain HTTP Tailscale/LAN origins.
 * Falls back to a temporary off-screen <textarea> + document.execCommand('copy') when
 * navigator.clipboard is restricted on non-HTTPS origins.
 */
export async function copyToClipboard(
  text: string,
  options?: { toastLabel?: string; silent?: boolean },
): Promise<boolean> {
  let ok = false;

  if (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    window.isSecureContext &&
    navigator.clipboard?.writeText
  ) {
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
  }

  if (!ok && typeof document !== 'undefined' && document.body) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    textarea.style.fontSize = '16px';
    document.body.appendChild(textarea);

    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      ok = typeof document.execCommand === 'function' ? Boolean(document.execCommand('copy')) : false;
    } catch {
      ok = false;
    } finally {
      document.body.removeChild(textarea);
    }
  }

  if (!options?.silent && typeof window !== 'undefined') {
    emitClipboardToast(
      ok
        ? options?.toastLabel || 'Copied to clipboard'
        : 'Clipboard unavailable on this origin',
      ok,
    );
  }

  return ok;
}
