import React, { useEffect, useState } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import { subscribeClipboardToasts, type ClipboardToastEvent } from '../utils/clipboard';

export const ClipboardToastHost: React.FC = () => {
  const [toast, setToast] = useState<ClipboardToastEvent | null>(null);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeClipboardToasts((ev) => {
      setToast(ev);
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setToast(null), 1900);
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-[110]"
    >
      <div
        className={`glass-chrome flex items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-medium ink-1 shadow-xl ${
          toast.success ? 'border-emerald-400/40' : 'border-rose-400/40'
        }`}
      >
        {toast.success ? (
          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        ) : (
          <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
        )}
        <span>{toast.message}</span>
      </div>
    </div>
  );
};
