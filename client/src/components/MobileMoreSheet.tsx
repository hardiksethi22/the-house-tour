import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Compass,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Terminal,
  X,
} from 'lucide-react';
import type { LeftNavPage } from './LeftNavRail';
import { usePrivacy } from '../utils/privacy';

export interface MobileMoreSheetProps {
  open: boolean;
  activePage: LeftNavPage;
  readOnly?: boolean;
  demoMode?: boolean;
  privacyEnabled: boolean;
  auditCriticalCount: number;
  tabsCount: number;
  onClose: () => void;
  onNavigate: (page: LeftNavPage) => void;
  onOpenSettings: () => void;
  onOpenGoblin: () => void;
  onTogglePrivacy: () => void;
}

/**
 * Mobile action sheet exposing secondary workspace views, Rack Blueprint, Settings, and Privacy Mode.
 */
export const MobileMoreSheet: React.FC<MobileMoreSheetProps> = ({
  open,
  activePage,
  readOnly = false,
  demoMode = false,
  privacyEnabled,
  auditCriticalCount,
  tabsCount,
  onClose,
  onNavigate,
  onOpenSettings,
  onOpenGoblin,
  onTogglePrivacy,
}) => {
  const privacy = usePrivacy();
  const isPrivacyOn = privacyEnabled || privacy.enabled;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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

  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-end justify-center lg:hidden bg-black/55 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="More views and controls"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-rail animate-panel-in w-full max-w-lg rounded-t-3xl border-t border-white/[0.12] px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl shadow-black/70 space-y-4"
      >
        {/* Grab handle & Sheet Header */}
        <div className="space-y-2">
          <div
            className="mx-auto h-1 w-10 rounded-full"
            style={{ backgroundColor: 'var(--surface-border-strong)' }}
            aria-hidden="true"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold tracking-tight ink-1">Workspace & Tools</h2>
              {demoMode && (
                <span className="pill-warn rounded-full border px-2 py-0.5 text-[10.5px] font-medium">
                  Demo
                </span>
              )}
              {readOnly && (
                <span className="pill-warn inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium">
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

        {/* Secondary Views */}
        <div className="space-y-1.5">
          <p className="px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] ink-3">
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
                  className={`flex min-h-[44px] items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-left text-xs font-medium transition cursor-pointer ${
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
          <p className="px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] ink-3">
            Tools & Preferences
          </p>
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenGoblin();
                }}
                className="surface-chip flex min-h-[44px] items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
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
                className="surface-chip flex min-h-[44px] items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" />
                <span className="truncate">Settings</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onTogglePrivacy}
              aria-pressed={isPrivacyOn}
              className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs font-medium transition cursor-pointer ${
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
                <span className="font-mono text-[10.5px] ink-3 shrink-0">⌘⇧P</span>
              </span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-mono ${
                  isPrivacyOn ? 'bg-emerald-500/20 text-emerald-300' : 'surface-chip ink-3'
                }`}
              >
                {isPrivacyOn ? 'Masked' : 'Off'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
