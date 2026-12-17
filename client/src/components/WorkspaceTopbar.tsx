import React from 'react';
import {
  Command,
  Eye,
  EyeOff,
  LogOut,
  Menu,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
} from 'lucide-react';
import { MOBILE_PAGE_TITLES, PAGE_TITLES, type NavPage } from '../app/navigation';
import { usePrivacy } from '../utils/privacy';

export type DoctorAlertTone = 'none' | 'warn' | 'fail';

interface WorkspaceTopbarProps {
  page: NavPage;
  brandDisplayName: string;
  demoMode: boolean;
  readOnly: boolean;
  /** Pages that live in the navigation drawer on mobile get a highlighted menu button. */
  isDrawerHostedActive: boolean;
  showTour: boolean;
  tourOpen: boolean;
  tourStep: number;
  tourStepCount: number;
  doctorAlertTone: DoctorAlertTone;
  refreshing: boolean;
  onOpenMobileNav: () => void;
  onBrandClick: () => void;
  onTourButton: () => void;
  onOpenDoctor: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onRefresh: () => void;
  /** Present only when password auth is active. */
  onLogout?: () => void;
}

/** Slim contextual top bar: page title, live context and global actions. */
export const WorkspaceTopbar: React.FC<WorkspaceTopbarProps> = ({
  page,
  brandDisplayName,
  demoMode,
  readOnly,
  isDrawerHostedActive,
  showTour,
  tourOpen,
  tourStep,
  tourStepCount,
  doctorAlertTone,
  refreshing,
  onOpenMobileNav,
  onBrandClick,
  onTourButton,
  onOpenDoctor,
  onOpenPalette,
  onOpenSettings,
  onRefresh,
  onLogout,
}) => {
  const privacy = usePrivacy();

  return (
    <header className="glass-chrome shrink-0 pt-[env(safe-area-inset-top,0px)] px-3 sm:px-6 border-b border-white/[0.08] z-40">
      <div className="h-14 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpenMobileNav}
            className={`lg:hidden relative flex items-center justify-center h-10 w-10 rounded-xl cursor-pointer shrink-0 transition ${
              isDrawerHostedActive
                ? 'liquid-pill ink-1'
                : 'surface-chip ink-2 hover:ink-1'
            }`}
            aria-label="Open navigation drawer"
            title={
              isDrawerHostedActive
                ? `Open menu (currently on ${page})`
                : 'Open navigation drawer'
            }
          >
            <Menu className="w-4 h-4" />
            {isDrawerHostedActive && (
              <span className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>

          {/* Mobile Navigation Title + Live Context */}
          <div className="lg:hidden min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-tight ink-1 leading-tight">
                {MOBILE_PAGE_TITLES[page]}
              </h1>
              {readOnly && (
                <span
                  className="pill-warn inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                  title="Read-only mode"
                >
                  RO
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onBrandClick}
              className="flex items-center gap-1.5 text-[11px] ink-3 truncate max-w-full cursor-pointer"
              title={`${brandDisplayName} · Go to Overview`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  demoMode ? 'bg-amber-400' : 'bg-emerald-400'
                }`}
              />
              <span className="truncate">{brandDisplayName}</span>
            </button>
          </div>

          <h1 className="hidden lg:block truncate text-[17px] font-semibold tracking-tight ink-1">
            {PAGE_TITLES[page]}
          </h1>

          {readOnly && (
            <span
              className="pill-warn hidden lg:inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
              title="SSH terminals & mutations disabled by READ_ONLY=true"
            >
              <Shield className="w-3 h-3" /> Read-Only
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {showTour && (
            <button
              type="button"
              onClick={onTourButton}
              title="Interactive Feature Walkthrough"
              aria-label={
                tourOpen
                  ? `Tour ${tourStep + 1}/${tourStepCount}: interactive feature walkthrough`
                  : 'Tour: interactive feature walkthrough'
              }
              aria-pressed={tourOpen}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full h-9 px-2.5 text-xs font-medium border cursor-pointer transition ${
                tourOpen ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[#8dc7ff] shrink-0" />
              <span className="text-[11px] sm:text-xs">
                {/* Trailing space keeps "Tour 1/9" one phrase for the accessible-name check (WCAG 2.5.3). */}
                <span className="hidden sm:inline">Tour{tourOpen ? ' ' : ''}</span>
                {tourOpen && (
                  <span className="font-mono tabular-nums">
                    {tourStep + 1}/{tourStepCount}
                  </span>
                )}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenDoctor}
            title="Run Cluster Doctor diagnostics (DNS, Docker, Syncthing & Edge)"
            aria-label="Open Cluster Doctor diagnostics"
            className="hidden sm:inline-flex surface-chip relative items-center justify-center gap-1.5 rounded-full border h-9 px-2.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer transition"
          >
            <Stethoscope className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Doctor</span>
            {doctorAlertTone !== 'none' && (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  doctorAlertTone === 'fail' ? 'bg-rose-400' : 'bg-amber-400'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={privacy.toggle}
            title="Privacy / Screenshot Redaction Mode (⌘⇧P / Ctrl+Shift+P)"
            // Accessible name must contain the visible "Privacy"/"Masked" text (WCAG 2.5.3).
            aria-label={privacy.enabled ? 'Masked: Privacy Mode on' : 'Privacy Mode'}
            aria-pressed={privacy.enabled}
            aria-keyshortcuts="Meta+Shift+P Control+Shift+P"
            className={`hidden sm:inline-flex items-center justify-center gap-1.5 rounded-full h-9 px-2.5 text-xs font-medium border cursor-pointer transition ${
              privacy.enabled
                ? 'pill-ok'
                : 'surface-chip ink-2 hover:ink-1'
            }`}
          >
            {privacy.enabled ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span className="hidden md:inline">{privacy.enabled ? 'Masked' : 'Privacy'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenPalette}
            className="liquid-pill inline-flex items-center justify-center gap-1.5 rounded-full h-9 w-9 sm:w-auto sm:px-3 text-xs cursor-pointer"
            title="Quick Jump (Cmd+K or /)"
            aria-keyshortcuts="Meta+K Control+K /"
          >
            <Command className="w-3.5 h-3.5 ink-2" aria-hidden="true" />
            {/* Name comes from this text so it always matches what sighted users see. */}
            <span className="sr-only sm:not-sr-only font-medium">Search</span>
            <kbd
              aria-hidden="true"
              className="surface-chip hidden md:inline rounded px-1.5 py-0.5 text-[10px] font-sans ink-2"
            >
              ⌘ K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="liquid-pill inline-flex items-center justify-center rounded-full h-9 w-9 cursor-pointer"
            title="Settings — Appearance, Themes & Integrations"
            aria-label="Settings"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onRefresh}
            className="hidden sm:inline-flex liquid-pill items-center justify-center rounded-full h-9 w-9 cursor-pointer"
            title="Refresh metrics now"
            aria-label="Refresh metrics"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="hidden sm:inline-flex surface-chip items-center justify-center rounded-full h-9 w-9 ink-2 hover:ink-1 cursor-pointer"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
