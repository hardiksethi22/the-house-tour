import React from 'react';
import {
  AppWindow,
  Command,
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
  SlidersHorizontal,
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

export const WORKSPACE_NAV_ITEMS: Array<{
  id: LeftNavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'apps', label: 'Apps', icon: AppWindow },
  { id: 'flows', label: 'Flows', icon: GitBranch },
  { id: 'tailmesh', label: 'Tailmesh', icon: Share2 },
  { id: 'audit', label: 'Security Audit', icon: ShieldAlert },
  { id: 'servers', label: 'Servers & Disks', icon: HardDrive },
  { id: 'files', label: 'Files', icon: FolderOpen },
  { id: 'terminals', label: 'Terminals', icon: Terminal },
];

interface LeftNavRailProps {
  brand: BrandConfig;
  demoMode: boolean;
  readOnly?: boolean;
  appsCount: number;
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
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onOpenGoblin: () => void;
}

export const LeftNavRail: React.FC<LeftNavRailProps> = ({
  brand,
  demoMode,
  readOnly = false,
  appsCount,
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
  onOpenSearch,
  onOpenSettings,
  onOpenGoblin,
}) => {
  const privacy = usePrivacy();
  const displayBrand = privacy.redactBrandName(brand.name);

  const renderBody = (isMobileDrawer: boolean) => {
    const slim = collapsed && !isMobileDrawer;

    return (
      <div className="flex h-full flex-col justify-between">
        {/* Top Brand + Collapse */}
        <div className="shrink-0 px-3 pt-3.5 pb-3 border-b border-white/[0.07]">
          <div className={`flex items-center ${slim ? 'flex-col gap-2' : 'justify-between gap-2'}`}>
            <div className="flex items-center gap-2.5 min-w-0">
                <button
                type="button"
                onClick={() => {
                  onBrandClick();
                  if (isMobileDrawer) onCloseMobile();
                }}
                title={`${displayBrand} · Go to Home`}
                className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
              >
                <span className="surface-chip flex h-9 w-9 shrink-0 items-center justify-center rounded-xl group-hover:border-white/30 transition">
                  <Network className="w-4 h-4 ink-1" />
                </span>
                {!slim && (
                  <span className="truncate text-sm font-semibold tracking-tight ink-1 group-hover:text-white transition">
                    {displayBrand}
                  </span>
                )}
              </button>
            </div>

            {isMobileDrawer ? (
              <button
                type="button"
                onClick={onCloseMobile}
                className="surface-chip rounded-xl p-1.5 ink-2 hover:ink-1 cursor-pointer shrink-0"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleCollapse}
                title={slim ? 'Expand left sidebar' : 'Collapse left sidebar'}
                className="surface-chip rounded-xl p-1.5 ink-3 hover:ink-1 cursor-pointer shrink-0"
                aria-label={slim ? 'Expand left sidebar' : 'Collapse left sidebar'}
              >
                {slim ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>

          {!slim && (
            <div className="mt-2 flex items-center gap-1.5 pl-0.5">
              <button
                type="button"
                onClick={onToggleDemoMode}
                title={`Switch to ${demoMode ? 'Live telemetry' : 'Demo preview'}`}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border cursor-pointer transition ${
                  demoMode ? 'pill-warn' : 'pill-ok'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    demoMode ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
                  }`}
                />
                {demoMode ? 'Demo' : 'Live'}
              </button>
              <span className="font-mono text-[10px] ink-3 tabular-nums">
                {lastTickAgeSec}s ago
              </span>
            </div>
          )}
        </div>

        {/* Workspace Navigation */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-3">
          {!slim && (
            <div className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider ink-3">
              Workspace
            </div>
          )}
          <nav className="space-y-1" aria-label="Primary navigation">
            {WORKSPACE_NAV_ITEMS.map((item) => {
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
                  className={`group relative flex w-full items-center ${
                    slim ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-xl text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'liquid-pill ink-1'
                      : 'ink-2 hover:ink-1 hover:bg-white/[0.045]'
                  }`}
                >
                  {active && !slim && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0.5 top-2 bottom-2 w-0.5 rounded-full bg-white/80"
                    />
                  )}
                  <span className={`flex items-center gap-2.5 min-w-0 ${slim ? '' : 'pl-1'}`}>
                    <span className="relative shrink-0">
                      <Icon className="w-4 h-4" />
                      {slim && item.id === 'audit' && auditCriticalCount > 0 && (
                        <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-rose-400" />
                      )}
                    </span>
                    {!slim && <span className="truncate">{label}</span>}
                  </span>

                  {!slim && (
                    <>
                      {item.id === 'apps' && (
                        <span className="font-mono text-[10px] ink-3">{appsCount}</span>
                      )}
                      {item.id === 'audit' && auditCriticalCount > 0 && (
                        <span className="pill-err rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none">
                          {auditCriticalCount}
                        </span>
                      )}
                      {item.id === 'servers' && upgradesCount > 0 && (
                        <span className="pill-warn rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none">
                          {upgradesCount}
                        </span>
                      )}
                      {item.id === 'terminals' && tabsCount > 0 && (
                        <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-1 leading-none">
                          {tabsCount}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Tools Dock */}
        <div className="shrink-0 p-2.5 border-t border-white/[0.07] space-y-1.5">
          {slim ? (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenSearch}
                title="Command Palette (Cmd+K)"
                className="liquid-pill flex h-9 w-9 items-center justify-center rounded-xl cursor-pointer"
              >
                <Command className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                title="Appearance & Telemetry"
                className="surface-chip flex h-9 w-9 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={onOpenSearch}
                className="surface-chip flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs ink-2 hover:ink-1 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Command className="w-3.5 h-3.5" />
                  Quick Jump
                </span>
                <kbd className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10px] ink-3">
                  ⌘K
                </kbd>
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="surface-chip flex flex-1 items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Settings
                </button>
                <button
                  type="button"
                  onClick={onOpenGoblin}
                  title="Homelab Rack Blueprint (Easter Egg)"
                  className="surface-chip flex items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer"
                >
                  <Compass className="w-3.5 h-3.5" />
                  Rack
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Permanent Docked Rail */}
      <aside
        className={`hidden lg:flex flex-col shrink-0 h-full border-r border-white/[0.08] bg-[#0c0c0f]/95 backdrop-blur-md transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'w-[70px]' : 'w-[220px]'
        }`}
      >
        {renderBody(false)}
      </aside>

      {/* Mobile / Tablet Slide-over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden bg-black/60 backdrop-blur-xs"
          onClick={onCloseMobile}
          role="dialog"
          aria-modal="true"
          aria-label="Workspace navigation"
        >
          <aside
            className="h-full w-[256px] max-w-[85vw] border-r border-white/[0.1] bg-[#0c0c0f] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {renderBody(true)}
          </aside>
        </div>
      )}
    </>
  );
};
