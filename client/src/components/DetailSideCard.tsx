import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface DetailSideCardProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Use a wider side sheet for code/log inspection panels on tablet and desktop. */
  wide?: boolean;
  /**
   * On tablet and desktop, render as a non-modal inspector: no dimmed backdrop,
   * and the page behind stays interactive so the user can see what the panel
   * describes and pick another item. Phones keep the modal bottom sheet.
   */
  inspector?: boolean;
}

const WIDE_QUERY = '(min-width: 640px)';

export const DetailSideCard: React.FC<DetailSideCardProps> = ({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide = false,
  inspector = false,
}) => {
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const lastResetKeyRef = useRef<string | null>(null);
  const [isWide, setIsWide] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(WIDE_QUERY).matches : false,
  );
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ y: number; time: number; pointerId: number } | null>(null);

  useEffect(() => {
    if (!open) {
      lastResetKeyRef.current = null;
      setDragY(0);
      setIsDragging(false);
      return;
    }
    const resetKey = title;
    if (lastResetKeyRef.current !== resetKey && scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
      lastResetKeyRef.current = resetKey;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, title]);

  useEffect(() => {
    if (!inspector || typeof window === 'undefined') return;
    const mq = window.matchMedia(WIDE_QUERY);
    const onChange = () => setIsWide(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [inspector]);

  if (!open || typeof document === 'undefined') return null;
  const nonModal = inspector && isWide;

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (typeof window !== 'undefined' && window.innerWidth >= 640) return;
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, time: performance.now(), pointerId: e.pointerId };
    setIsDragging(true);
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== e.pointerId) return;
    const dy = e.clientY - dragStartRef.current.y;
    // Rubber-band resistance when dragging upward past rest
    if (dy < 0) {
      setDragY((dy * 120) / (120 + Math.abs(dy) * 0.55) * 0.35);
    } else {
      setDragY(dy);
    }
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== e.pointerId) return;
    const dy = e.clientY - dragStartRef.current.y;
    const elapsed = Math.max(1, performance.now() - dragStartRef.current.time);
    const velocity = dy / elapsed;
    dragStartRef.current = null;
    setIsDragging(false);
    if (dy > 110 || velocity > 0.45) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[90] flex items-end sm:items-stretch sm:justify-end bg-black/55 backdrop-blur-sm ${
        inspector ? 'sm:pointer-events-none sm:bg-transparent sm:backdrop-blur-none' : ''
      }`}
      onClick={onClose}
      role="dialog"
      aria-modal={!nonModal}
      aria-label={title}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        style={
          dragY !== 0 || isDragging
            ? {
                transform: `translateY(${dragY}px)`,
                transition: isDragging ? 'none' : 'transform 260ms var(--ease-drawer)',
              }
            : undefined
        }
        className={`pointer-events-auto glass-rail animate-sheet-in sm:animate-drawer-in flex max-h-[90dvh] sm:max-h-none sm:h-dvh w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} flex-col rounded-t-3xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-white/[0.12] shadow-2xl shadow-black/70 overflow-hidden`}
      >
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          style={{ touchAction: 'pan-x' }}
          className="shrink-0 border-b border-white/[0.08] px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3.5 sm:pb-4"
        >
          <div
            className="sm:hidden mx-auto mb-2.5 h-1 w-10 rounded-full"
            style={{ backgroundColor: 'var(--surface-border-strong)' }}
            aria-hidden="true"
          />
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-[15px] sm:text-base font-semibold tracking-tight ink-1">
                {title}
              </h2>
              {subtitle && (
                <p className="mt-0.5 line-clamp-2 sm:truncate text-xs ink-2">{subtitle}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close details panel"
              className="surface-chip flex h-9 w-9 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          ref={scrollBodyRef}
          className="scroll-pane flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4"
        >
          {children}
        </div>

        {footer && (
          <div className="shrink-0 border-t border-white/[0.08] px-4 sm:px-5 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))] flex flex-wrap items-center gap-2">
            {footer}
          </div>
        )}
      </aside>
    </div>,
    document.body,
  );
};
