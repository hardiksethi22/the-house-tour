import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CalendarClock,
  Compass,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  LogOut,
  RefreshCw,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Stethoscope,
  Terminal,
  X,
} from 'lucide-react';
import type { LeftNavPage } from './LeftNavRail';
import { usePrivacy } from '../utils/privacy';
import { GitHubStarLink } from './GitHubStarLink';

export interface MobileMoreSheetProps {
  open: boolean;
  activePage: LeftNavPage;
  readOnly?: boolean;
  demoMode?: boolean;
  privacyEnabled: boolean;
  auditCriticalCount: number;
  tabsCount: number;
  refreshing?: boolean;
  doctorAlertTone?: 'none' | 'warn' | 'fail';
  showLogout?: boolean;
  onClose: () => void;
  onNavigate: (page: LeftNavPage) => void;
  onOpenSettings: () => void;
  onOpenDoctor?: () => void;
  onRefresh?: () => void;
  onOpenGoblin: () => void;
  onTogglePrivacy: () => void;
  onLogout?: () => void;
}

/**
 * Mobile action sheet exposing secondary workspace views, Cluster Doctor, Refresh, Rack Blueprint, Settings, and Privacy Mode.
 */
export const MobileMoreSheet: React.FC<MobileMoreSheetProps> = ({
  open,
  activePage,
  readOnly = false,
  demoMode = false,
  privacyEnabled,
  auditCriticalCount,
  tabsCount,
  refreshing = false,
  doctorAlertTone = 'none',
  showLogout = false,
  onClose,
  onNavigate,
  onOpenSettings,
  onOpenDoctor,
  onRefresh,
  onOpenGoblin,
  onTogglePrivacy,
  onLogout,
}) => {
  const privacy = usePrivacy();
  const isPrivacyOn = privacyEnabled || privacy.enabled;
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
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
      dragRef.current = null;
      dismissingRef.current = false;
      clearTransitionTimer();
      setEntered(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => () => clearTransitionTimer(), []);

  if (!open || typeof document === 'undefined') return null;

  const secondaryViews: Array<{
    id: LeftNavPage;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
    badgeTone?: 'err' | 'neutral';
  }> = [
    {
      id: 'audit',
      label: 'Security Audit',
      icon: ShieldAlert,
      badge: auditCriticalCount > 0 ? auditCriticalCount : undefined,
      badgeTone: 'err',
    },
    { id: 'jobs', label: 'Jobs', icon: CalendarClock },
    { id: 'flows', label: 'Flows', icon: GitBranch },
    { id: 'files', label: 'Files', icon: FolderOpen },
    {
      id: 'terminals',
      label: readOnly ? 'Logs' : 'Terminals',
      icon: Terminal,
      badge: tabsCount > 0 ? tabsCount : undefined,
      badgeTone: 'neutral',
    },
  ];

  const rubberBand = (dy: number) =>
    dy < 0 ? ((dy * 100) / (100 + Math.abs(dy) * 0.55)) * 0.3 : dy;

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
    if ((e.target as HTMLElement).closest('button, a')) return;
    clearTransitionTimer();
    const el = sheetRef.current;
    if (el) {
      el.classList.remove('animate-sheet-in');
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

    if (dy > 95 || velocity > 0.42) {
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
      className="fixed inset-0 z-[95] flex items-end justify-center lg:hidden bg-black/55 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="More views and controls"
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          if (e.target === sheetRef.current) setEntered(true);
        }}
        className={`glass-rail ${entered ? '' : 'animate-sheet-in'} w-full max-w-lg max-h-[85dvh] flex flex-col rounded-t-3xl border-t border-white/[0.12] shadow-2xl shadow-black/70 overflow-hidden`}
      >
        {/* Grab handle & Sheet Header */}
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          className="touch-none shrink-0 px-4 pt-3 pb-2 space-y-2"
        >
          <div
            className="mx-auto h-1 w-10 rounded-full"
            style={{ backgroundColor: 'var(--surface-border-strong)' }}
            aria-hidden="true"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold tracking-tight ink-1">Workspace & Tools</h2>
              {demoMode && (
                <span className="pill-warn rounded-full border px-2 py-0.5 text-[11px] font-medium">
                  Demo
                </span>
              )}
              {readOnly && (
                <span className="pill-warn inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium">
                  <Shield className="w-3 h-3" /> Read-Only
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close more menu"
              className="surface-chip flex h-9 w-9 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="scroll-pane flex-1 min-h-0 overflow-y-auto px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom,0px))] space-y-4">
          {/* Secondary Views */}
          <div className="space-y-1.5">
            <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] ink-3">
              Views
            </p>
            <div className="grid grid-cols-2 gap-2">
              {secondaryViews.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      onClose();
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-[46px] items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-left text-xs font-medium transition cursor-pointer ${
                      active ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge !== undefined && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums ${
                          item.badgeTone === 'err'
                            ? 'pill-err border'
                            : 'surface-chip ink-1'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tools & Preferences */}
          <div className="space-y-1.5">
            <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] ink-3">
              Tools & Preferences
            </p>
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                {onOpenDoctor && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDoctor();
                    }}
                    className="surface-chip flex min-h-[46px] items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Stethoscope className="w-4 h-4 shrink-0" />
                      <span className="truncate">Doctor</span>
                    </span>
                    {doctorAlertTone !== 'none' && (
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          doctorAlertTone === 'fail' ? 'bg-rose-400' : 'bg-amber-400'
                        }`}
                      />
                    )}
                  </button>
                )}
                {onRefresh && (
                  <button
                    type="button"
                    onClick={() => {
                      onRefresh();
                      onClose();
                    }}
                    className="surface-chip flex min-h-[46px] items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
                  >
                    <RefreshCw className={`w-4 h-4 shrink-0 ${refreshing ? 'animate-spin' : ''}`} />
                    <span className="truncate">Refresh Now</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenGoblin();
                  }}
                  className="surface-chip flex min-h-[46px] items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
                >
                  <Compass className="w-4 h-4 shrink-0" />
                  <span className="truncate">Rack Blueprint</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="surface-chip flex min-h-[46px] items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
                >
                  <SlidersHorizontal className="w-4 h-4 shrink-0" />
                  <span className="truncate">Settings</span>
                </button>
              </div>

              <button
                type="button"
                onClick={onTogglePrivacy}
                aria-pressed={isPrivacyOn}
                className={`flex min-h-[46px] w-full items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs font-medium transition cursor-pointer ${
                  isPrivacyOn ? 'pill-ok' : 'surface-chip ink-2 hover:ink-1'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {isPrivacyOn ? (
                    <EyeOff className="w-4 h-4 shrink-0" />
                  ) : (
                    <Eye className="w-4 h-4 shrink-0" />
                  )}
                  <span className="truncate">Privacy Mode</span>
                  <span className="font-mono text-[11px] ink-3 shrink-0">⌘⇧P</span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-mono ${
                    isPrivacyOn ? 'bg-emerald-500/20 text-emerald-300' : 'surface-chip ink-3'
                  }`}
                >
                  {isPrivacyOn ? 'Masked' : 'Off'}
                </span>
              </button>

              {showLogout && onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onLogout();
                  }}
                  className="surface-chip flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium text-rose-300 cursor-pointer transition"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                  <span>Sign Out</span>
                </button>
              )}

              <GitHubStarLink className="min-h-[44px] w-full" />
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
