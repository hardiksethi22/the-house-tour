import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface GlassSelectOption {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface GlassSelectProps {
  id?: string;
  value: string;
  options: GlassSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  size?: 'sm' | 'md';
  menuAlign?: 'left' | 'right';
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  transformOrigin: string;
}

/**
 * Theme-aware frosted glass select rendered in a portal so it never clips inside
 * drawers, cards, or scroll containers, with full keyboard navigation.
 */
export const GlassSelect: React.FC<GlassSelectProps> = ({
  id,
  value,
  options,
  onChange,
  disabled = false,
  placeholder = 'Select…',
  ariaLabel,
  className = '',
  triggerClassName = '',
  size = 'md',
  menuAlign = 'left',
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((o) => o.value === value),
    [options, value],
  );
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const [activeIndex, setActiveIndex] = useState<number>(Math.max(0, selectedIndex));

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 168), vw - 16);
    const desiredLeft = menuAlign === 'right' ? rect.right - width : rect.left;
    const left = Math.max(8, Math.min(desiredLeft, vw - width - 8));
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const originX = Math.round(Math.max(0, Math.min(width, rect.left + rect.width / 2 - left)));
    const next: MenuCoords = openUp
      ? {
          bottom: vh - rect.top + 6,
          left,
          width,
          maxHeight: Math.min(280, Math.max(120, spaceAbove - 6)),
          transformOrigin: `${originX}px bottom`,
        }
      : {
          top: rect.bottom + 6,
          left,
          width,
          maxHeight: Math.min(280, Math.max(120, spaceBelow - 6)),
          transformOrigin: `${originX}px top`,
        };
    setCoords((prev) =>
      prev &&
      prev.top === next.top &&
      prev.bottom === next.bottom &&
      prev.left === next.left &&
      prev.width === next.width &&
      prev.maxHeight === next.maxHeight &&
      prev.transformOrigin === next.transformOrigin
        ? prev
        : next,
    );
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : options.findIndex((o) => !o.disabled));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onRelayout = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current?.contains(e.target as Node)) return;
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        updatePosition();
      });
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open]);

  const moveActive = (delta: 1 | -1) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let i = 0; i < options.length; i++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const commit = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveActive(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveActive(-1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (activeIndex >= 0) commit(activeIndex);
    } else if (e.key === 'Home' && open) {
      e.preventDefault();
      setActiveIndex(options.findIndex((o) => !o.disabled));
    } else if (e.key === 'End' && open) {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i].disabled) {
          setActiveIndex(i);
          break;
        }
      }
    }
  };

  const sizeClass =
    size === 'sm'
      ? 'px-2.5 py-1.5 text-[11px] rounded-xl gap-2 min-h-[30px]'
      : 'px-3 py-2 text-xs rounded-xl gap-2.5 min-h-[34px]';

  return (
    <div className={`relative min-w-0 ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-value={value}
        onClick={() => !disabled && setOpen((cur) => !cur)}
        onKeyDown={handleKeyDown}
        className={`glass-input w-full flex items-center justify-between text-left ink-1 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus:outline-none ${sizeClass} ${triggerClassName}`}
      >
        <span className={`truncate ${selected ? 'ink-1 font-medium' : 'ink-3'}`}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 ink-3 motion-safe:transition-transform duration-150 ease-[var(--ease-out)] ${
            open ? 'rotate-180 ink-1' : ''
          }`}
        />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: coords.width,
              maxHeight: coords.maxHeight,
              transformOrigin: coords.transformOrigin,
              zIndex: 1200,
            }}
            className="glass-popover scroll-pane overflow-y-auto rounded-2xl p-1.5 animate-popover-in"
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs ink-3">No options</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => !opt.disabled && setActiveIndex(idx)}
                    onClick={() => commit(idx)}
                    className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'glass-popover-selected font-semibold ink-1'
                        : isActive
                          ? 'glass-popover-active ink-1'
                          : 'ink-2 hover:ink-1'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {opt.hint && (
                        <span className="font-mono text-[10.5px] ink-3">{opt.hint}</span>
                      )}
                      {isSelected && <Check className="w-3.5 h-3.5 text-[#6ba8f5]" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
