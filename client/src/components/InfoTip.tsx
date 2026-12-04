import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

interface InfoTipProps {
  label?: string;
  content: React.ReactNode;
  className?: string;
  widthClass?: string;
}

export const InfoTip: React.FC<InfoTipProps> = ({
  label = 'More details',
  content,
  className = '',
  widthClass = 'w-64',
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const open = hovered || pinned;

  const updatePos = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const above = spaceBelow < 190 && rect.top > 190;
    const left = Math.max(12, Math.min(window.innerWidth - 276, rect.left + rect.width / 2 - 128));
    setCoords({
      top: above ? rect.top - 8 : rect.bottom + 8,
      left,
      above,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onScrollOrResize = () => updatePos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!triggerRef.current?.contains(target) && !popRef.current?.contains(target)) {
        setPinned(false);
      }
    };

    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  const scheduleClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => setHovered(false), 120);
  };

  const cancelClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setPinned((p) => !p);
        }}
        onMouseEnter={() => {
          cancelClose();
          setHovered(true);
        }}
        onMouseLeave={scheduleClose}
        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-zinc-400 transition hover:border-white/25 hover:bg-white/10 hover:text-zinc-100 cursor-pointer ${
          pinned ? 'border-white/30 bg-white/12 text-zinc-100' : ''
        } ${className}`}
      >
        <Info className="w-3 h-3" />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popRef}
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              transform: coords.above ? 'translateY(-100%)' : undefined,
              zIndex: 120,
            }}
            className={`${widthClass} animate-modal-in rounded-2xl border border-white/15 bg-[#16161b] p-3 text-[11.5px] leading-relaxed text-zinc-200 shadow-2xl`}
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
};
