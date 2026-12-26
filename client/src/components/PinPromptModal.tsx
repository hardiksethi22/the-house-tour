import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Lock, X } from 'lucide-react';

export const TERMINAL_PIN_STORAGE_KEY = 'homelab_pin';

export function getStoredPin(): string {
  try {
    return sessionStorage.getItem(TERMINAL_PIN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredPin(pin: string): void {
  try {
    sessionStorage.setItem(TERMINAL_PIN_STORAGE_KEY, pin);
  } catch {
    // ignore storage errors
  }
}

export function clearStoredPin(): void {
  try {
    sessionStorage.removeItem(TERMINAL_PIN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function buildPinHeaders(overridePin?: string): Record<string, string> {
  const pin = overridePin ?? getStoredPin();
  return pin ? { 'x-terminal-pin': pin } : {};
}

export interface PinPromptModalProps {
  open: boolean;
  reason?: string;
  onVerified: (pin: string) => void;
  onCancel: () => void;
}

export const PinPromptModal: React.FC<PinPromptModalProps> = ({
  open,
  reason,
  onVerified,
  onCancel,
}) => {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue('');
    setError('');
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value) {
      setError('Enter your Terminal PIN.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/pin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: value }),
      });
      const body = (await res.json().catch(() => ({}))) as { valid?: boolean; error?: string };
      if (!res.ok) {
        setError(body.error || `Verification failed (HTTP ${res.status})`);
        return;
      }
      if (!body.valid) {
        setError('Incorrect terminal PIN.');
        return;
      }
      setStoredPin(value);
      onVerified(value);
    } catch {
      setError('Network error while verifying PIN.');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pin-prompt-title"
      onClick={onCancel}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="glass-popover w-full max-w-sm rounded-3xl border border-white/[0.12] p-5 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="surface-chip flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ink-1">
              <Lock className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="pin-prompt-title" className="text-sm font-semibold ink-1">
                Terminal PIN Required
              </h2>
              <p className="text-[11px] ink-3">
                {reason || 'Enter HOMELAB_TERMINAL_PIN to continue.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel PIN prompt"
            className="surface-chip rounded-lg p-1 ink-3 hover:ink-1 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2">
          <input
            ref={inputRef}
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Enter PIN..."
            aria-label="Terminal PIN"
            autoComplete="off"
            className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm ink-1"
          />
          {error && <p className="text-xs text-rose-400">{error}</p>}
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="surface-chip rounded-full px-3.5 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="liquid-pill rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {submitting ? 'Verifying…' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
};

export function usePinPrompt(): {
  requestPin: (reason?: string) => Promise<string | null>;
  pinModal: React.ReactNode;
} {
  const [state, setState] = useState<{ open: boolean; reason?: string }>({ open: false });
  const resolverRef = useRef<((pin: string | null) => void) | null>(null);

  const settle = useCallback((result: string | null) => {
    setState({ open: false });
    const resolve = resolverRef.current;
    resolverRef.current = null;
    resolve?.(result);
  }, []);

  const requestPin = useCallback((reason?: string) => {
    if (resolverRef.current) {
      resolverRef.current(null);
      resolverRef.current = null;
    }
    return new Promise<string | null>((resolve) => {
      resolverRef.current = resolve;
      setState({ open: true, reason });
    });
  }, []);

  const pinModal = (
    <PinPromptModal
      open={state.open}
      reason={state.reason}
      onVerified={(pin) => settle(pin)}
      onCancel={() => settle(null)}
    />
  );

  return { requestPin, pinModal };
}
