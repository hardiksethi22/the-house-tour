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
  const sheetRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const lastResetKeyRef = useRef<string | null>(null);
  const [isWide, setIsWide] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(WIDE_QUERY).matches : false,
  );
  const [entered, setEntered] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    samples: Array<{ y: number; t: number }>;
  } | null>(null);
  const dismissingRef = useRef(false);
  const transitionTimerRef = useRef<number | null>(null);

  const clearTransitionTimer = () => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      lastResetKeyRef.current = null;
      dragRef.current = null;
      dismissingRef.current = false;
      clearTransitionTimer();
      setEntered(false);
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

  useEffect(() => () => clearTransitionTimer(), []);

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

  const rubberBand = (dy: number) =>
    dy < 0 ? ((dy * 120) / (120 + Math.abs(dy) * 0.55)) * 0.35 : dy;

  const recordSample = (y: number, t: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.samples.push({ y, t });
    if (drag.samples.length > 4) drag.samples.shift();
  };

  const computeVelocity = (samples: Array<{ y: number; t: number }>) => {
    const recent = samples.slice(-3);
    if (recent.length < 2) return 0;
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (performance.now() - last.t > 100) return 0;
    const dt = last.t - first.t;
    return dt > 0 ? (last.y - first.y) / dt : 0;
  };

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dismissingRef.current) return;
    if (typeof window !== 'undefined' && window.innerWidth >= 640) return;
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    clearTransitionTimer();
    const el = sheetRef.current;
    if (el) {
      el.classList.remove('animate-sheet-in', 'sm:animate-drawer-in');
      el.style.transition = 'none';
    }
    setEntered(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    const now = performance.now();
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      samples: [{ y: e.clientY, t: now }],
    };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    recordSample(e.clientY, performance.now());
    const el = sheetRef.current;
    if (!el) return;
    el.style.transform = `translate3d(0, ${rubberBand(e.clientY - drag.startY)}px, 0)`;
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    recordSample(e.clientY, performance.now());
    const dy = e.clientY - drag.startY;
    const velocity = computeVelocity(drag.samples);
    dragRef.current = null;
    const el = sheetRef.current;
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (dy > 110 || velocity > 0.45) {
      if (!el || reduceMotion) {
        onCloseRef.current();
        return;
      }
      dismissingRef.current = true;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTransitionTimer();
        el.removeEventListener('transitionend', onEnd);
        onCloseRef.current();
      };
      const onEnd = (ev: TransitionEvent) => {
        if (ev.target === el && ev.propertyName === 'transform') done();
      };
      el.addEventListener('transitionend', onEnd);
      el.style.transition = 'transform 220ms var(--ease-drawer)';
      el.style.transform = 'translate3d(0, 100%, 0)';
      transitionTimerRef.current = window.setTimeout(done, 280);
      return;
    }

    if (!el) return;
    if (reduceMotion) {
      el.style.transition = '';
      el.style.transform = '';
      return;
    }
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target !== el || ev.propertyName !== 'transform') return;
      clearTransitionTimer();
      el.removeEventListener('transitionend', onEnd);
      if (!dragRef.current && !dismissingRef.current) {
        el.style.transition = '';
        el.style.transform = '';
      }
    };
    el.addEventListener('transitionend', onEnd);
    el.style.transition = 'transform 260ms var(--ease-drawer)';
    el.style.transform = 'translate3d(0, 0, 0)';
    transitionTimerRef.current = window.setTimeout(() => {
      el.removeEventListener('transitionend', onEnd);
      if (!dragRef.current && !dismissingRef.current) {
        el.style.transition = '';
        el.style.transform = '';
      }
    }, 320);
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
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          if (e.target === sheetRef.current) setEntered(true);
        }}
        className={`pointer-events-auto glass-rail ${entered ? '' : 'animate-sheet-in sm:animate-drawer-in'} flex max-h-[90dvh] sm:max-h-none sm:h-dvh w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} flex-col rounded-t-3xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-white/[0.12] shadow-2xl shadow-black/70 overflow-hidden`}
      >
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          className="touch-none sm:touch-auto shrink-0 border-b border-white/[0.08] px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3.5 sm:pb-4"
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
