import React from 'react';
import { createPortal } from 'react-dom';
import {
  AppWindow,
  Compass,
  FolderOpen,
  GitBranch,
  HardDrive,
  LayoutDashboard,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Share2,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type { BrandConfig } from '../../../shared/types';
import { usePrivacy } from '../utils/privacy';

export type LeftNavPage =
  | 'overview'
  | 'apps'
  | 'flows'
  | 'tailmesh'
  | 'audit'
  | 'servers'
  | 'files'
  | 'terminals';

export type WorkspaceNavGroupId = 'monitor' | 'network' | 'infrastructure';

export interface WorkspaceNavItem {
  id: LeftNavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: WorkspaceNavGroupId;
}

export const WORKSPACE_NAV_GROUPS: Array<{
  id: WorkspaceNavGroupId;
  label: string;
  items: WorkspaceNavItem[];
}> = [
  {
    id: 'monitor',
    label: 'Monitor',
    items: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: 'monitor' },
      { id: 'apps', label: 'Apps', icon: AppWindow, group: 'monitor' },
      { id: 'flows', label: 'Flows', icon: GitBranch, group: 'monitor' },
    ],
  },
  {
    id: 'network',
    label: 'Network & Posture',
    items: [
      { id: 'tailmesh', label: 'Tailmesh', icon: Share2, group: 'network' },
      { id: 'audit', label: 'Security Audit', icon: ShieldAlert, group: 'network' },
    ],
  },
  {
    id: 'infrastructure',
    label: 'Infrastructure',
    items: [
      { id: 'servers', label: 'Servers & Disks', icon: HardDrive, group: 'infrastructure' },
      { id: 'files', label: 'Files', icon: FolderOpen, group: 'infrastructure' },
      { id: 'terminals', label: 'Terminals', icon: Terminal, group: 'infrastructure' },
    ],
  },
];

export const WORKSPACE_NAV_ITEMS: WorkspaceNavItem[] = WORKSPACE_NAV_GROUPS.flatMap((g) => g.items);

interface LeftNavRailProps {
  brand: BrandConfig;
  demoMode: boolean;
  readOnly?: boolean;
  upgradesCount: number;
  tabsCount: number;
  auditCriticalCount?: number;
  activePage: LeftNavPage;
  collapsed: boolean;
  mobileOpen: boolean;
  lastTickAgeSec: number;
  onCloseMobile: () => void;
  onToggleCollapse: () => void;
  onNavigate: (page: LeftNavPage) => void;
  onToggleDemoMode: () => void;
  onBrandClick: () => void;
  onOpenGoblin: () => void;
}

export const LeftNavRail: React.FC<LeftNavRailProps> = ({
  brand,
  demoMode,
  readOnly = false,
  upgradesCount,
  tabsCount,
  auditCriticalCount = 0,
  activePage,
  collapsed,
  mobileOpen,
  lastTickAgeSec,
  onCloseMobile,
  onToggleCollapse,
  onNavigate,
  onToggleDemoMode,
  onBrandClick,
  onOpenGoblin,
}) => {
  const privacy = usePrivacy();
  const displayBrand = privacy.redactBrandName(brand.name);

  const renderBody = (isMobileDrawer: boolean) => {
    const slim = collapsed && !isMobileDrawer;

    return (
      <div className="flex h-full flex-col justify-between">
        {/* Top Brand + Collapse */}
        <div
          className={`shrink-0 px-3.5 pb-3 border-b border-white/[0.06] ${
            isMobileDrawer ? 'pt-[max(1rem,env(safe-area-inset-top,0px))]' : 'pt-4'
          }`}
        >
          <div className={`flex items-center ${slim ? 'flex-col gap-2.5' : 'justify-between gap-2'}`}>
            <button
              type="button"
              onClick={() => {
                onBrandClick();
                if (isMobileDrawer) onCloseMobile();
              }}
              title={`${displayBrand} · Go to Home`}
              className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
            >
              <span className="surface-chip flex h-8 w-8 shrink-0 items-center justify-center rounded-xl group-hover:border-white/30 transition">
                <Network className="w-4 h-4 ink-1" />
              </span>
              {!slim && (
                <span className="truncate text-sm font-semibold tracking-tight ink-1 group-hover:text-white transition">
                  {displayBrand}
                </span>
              )}
            </button>

            {isMobileDrawer ? (
              <button
                type="button"
                onClick={onCloseMobile}
                className="surface-chip flex h-9 w-9 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer shrink-0 transition"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleCollapse}
                title={slim ? 'Expand sidebar' : 'Collapse sidebar'}
                className="rounded-xl p-1.5 ink-3 hover:bg-white/[0.06] hover:ink-1 cursor-pointer shrink-0 transition"
                aria-label={slim ? 'Expand sidebar' : 'Collapse sidebar'}
              >
                {slim ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
              </button>
            )}
          </div>

          {!slim && (
            <div className="mt-2.5 flex items-center justify-between px-0.5">
              <button
                type="button"
                onClick={onToggleDemoMode}
                title={`Switch to ${demoMode ? 'Live telemetry' : 'Demo preview'}`}
                className="inline-flex items-center gap-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    demoMode ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
                  }`}
                />
                <span>{demoMode ? 'Demo Sandbox' : 'Live Stream'}</span>
              </button>
              <span className="font-mono text-[11px] ink-3 tabular-nums">{lastTickAgeSec}s</span>
            </div>
          )}
        </div>

        {/* Workspace Navigation */}
        <div className="scroll-pane flex-1 min-h-0 overflow-y-auto px-2.5 py-3.5">
          <nav
            className={slim ? 'space-y-3' : 'space-y-4'}
            aria-label="Primary navigation"
          >
            {WORKSPACE_NAV_GROUPS.map((group) => (
              <div key={group.id} className="space-y-0.5">
                {!slim && (
                  <div className="px-3 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] ink-3">
                    {group.label}
                  </div>
                )}
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activePage === item.id;
                    const label = item.id === 'terminals' && readOnly ? 'Logs' : item.label;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onNavigate(item.id);
                          if (isMobileDrawer) onCloseMobile();
                        }}
                        title={label}
                        aria-current={active ? 'page' : undefined}
                        className={`group relative flex w-full items-center whitespace-nowrap ${
                          slim ? 'justify-center px-2 py-2.5' : 'justify-between gap-2 px-3 py-2'
                        } rounded-xl text-[13px] font-medium transition cursor-pointer ${
                          active
                            ? 'liquid-pill ink-1'
                            : 'ink-2 hover:ink-1 hover:bg-white/[0.045]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span className="relative shrink-0">
                            <Icon className={`w-4 h-4 ${active ? 'ink-1' : 'ink-3 group-hover:ink-1'}`} />
                            {slim && item.id === 'audit' && auditCriticalCount > 0 && (
                              <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-rose-400" />
                            )}
                            {slim && item.id === 'servers' && upgradesCount > 0 && (
                              <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-400" />
                            )}
                          </span>
                          {!slim && <span className="truncate">{label}</span>}
                        </span>

                        {/* Show badges ONLY for active/actionable states */}
                        {!slim && (
                          <>
                            {item.id === 'audit' && auditCriticalCount > 0 && (
                              <span className="pill-err shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums">
                                {auditCriticalCount}
                              </span>
                            )}
                            {item.id === 'servers' && upgradesCount > 0 && (
                              <span className="pill-warn shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums">
                                {upgradesCount}
                              </span>
                            )}
                            {item.id === 'terminals' && tabsCount > 0 && (
                              <span className="surface-chip shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] ink-1 leading-none tabular-nums">
                                {tabsCount}
                              </span>
                            )}
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        {/* Bottom Tools Dock */}
        <div
          className={`shrink-0 p-2.5 border-t border-white/[0.06] ${
            isMobileDrawer ? 'pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onOpenGoblin();
              if (isMobileDrawer) onCloseMobile();
            }}
            title="Hardware Rack Blueprint"
            className={`surface-chip flex w-full items-center ${
              slim ? 'justify-center p-2.5' : 'justify-center gap-1.5 px-3 py-2'
            } rounded-xl text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition`}
          >
            <Compass className="w-4 h-4 shrink-0" />
            {!slim && <span>Rack Blueprint</span>}
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Permanent Docked Rail */}
      <aside
        className={`glass-rail hidden lg:flex flex-col shrink-0 h-full border-r border-white/[0.08] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'w-[70px]' : 'w-[224px]'
        }`}
      >
        {renderBody(false)}
      </aside>

      {/* Mobile / Tablet Slide-over Drawer */}
      {mobileOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[95] flex lg:hidden bg-black/55 backdrop-blur-sm"
            onClick={onCloseMobile}
            role="dialog"
            aria-modal="true"
            aria-label="Workspace navigation"
          >
            <aside
              className="glass-rail animate-panel-in h-dvh w-[280px] max-w-[85vw] border-r border-white/[0.1] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {renderBody(true)}
            </aside>
          </div>,
          document.body,
        )}
    </>
  );
};
