import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface DetailSideCardProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export const DetailSideCard: React.FC<DetailSideCardProps> = ({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass animate-panel-in flex h-full w-full max-w-md flex-col border-l border-white/[0.12] bg-[#0e0e12]/96 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-4 shrink-0">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight ink-1">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs ink-2">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details panel"
            className="surface-chip rounded-xl p-1.5 ink-2 hover:ink-1 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          {children}
        </div>

        {footer && (
          <div className="shrink-0 border-t border-white/[0.08] px-5 py-3.5 flex flex-wrap items-center gap-2">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
};
