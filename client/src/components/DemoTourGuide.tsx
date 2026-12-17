import React, { useMemo } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  ExternalLink,
  EyeOff,
  FolderOpen,
  GitBranch,
  HardDrive,
  LayoutGrid,
  Network,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { NavPage } from '../app/navigation';
import { PROJECT_REPO_URL } from '../utils/project';

export interface TourStep {
  id: string;
  page: NavPage;
  badge: string;
  title: string;
  summary: string;
  highlights: string[];
  tryActionLabel?: string;
  tryActionId?:
    | 'open-tailmesh-matrix'
    | 'run-audit'
    | 'open-containers'
    | 'open-demo-shell'
    | 'toggle-privacy'
    | 'open-command-palette';
  icon: React.ComponentType<{ className?: string }>;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'overview',
    page: 'overview',
    badge: 'Cluster Pulse',
    title: 'Welcome to The House Tour',
    summary:
      'A Liquid Glass, config-driven command center unifying multi-host telemetry, apps, mesh networking, security auditing, storage, files, and SSH in one workspace.',
    highlights: [
      'Unified Cluster Pulse ribbon, Key Services & Control Planes strip',
      'Interactive slide-over Detail Cards for every host, peer, and finding',
      'Pure static sandbox here — click freely across any host or service',
    ],
    tryActionLabel: 'Open Quick Jump (⌘K)',
    tryActionId: 'open-command-palette',
    icon: Activity,
  },
  {
    id: 'apps',
    page: 'apps',
    badge: 'Services',
    title: 'Five-State Health & Inner Widgets',
    summary:
      'Monitors service reachability separately from API health (healthy, basic, degraded, unreachable, offline) and auto-discovers unmapped Docker containers.',
    highlights: [
      'Native adapters for Immich, Jellyfin, Radarr, Sonarr, Prowlarr, Beszel & more',
      'Explicit "No API" pill when an app responds HTTP 200 without an API key',
      'Unmapped container drawer generates copy-ready YAML snippets',
    ],
    icon: LayoutGrid,
  },
  {
    id: 'flows',
    page: 'flows',
    badge: 'Architecture',
    title: 'Interactive Topologies & Container Bindings',
    summary:
      'Declarative React Flow stack diagrams where each node can bind to a real Docker container for live CPU/RAM metrics and 1-click log tailing.',
    highlights: [
      'Multiple flow tabs for Edge Ingress vs. Media & Download pipelines',
      'Live animated traffic edges customizable in Appearance Settings',
      'Click any node to inspect host bindings, endpoints & live logs',
    ],
    icon: GitBranch,
  },
  {
    id: 'tailmesh',
    page: 'tailmesh',
    badge: 'WireGuard Overlay',
    title: 'Tailmesh Topology, Policies & Matrix',
    summary:
      'Visualizes your live Tailscale overlay: Self, Direct P2P endpoints, DERP relays, subnet router zones, plus interactive ACL, Grant & SSH Policy diagrams.',
    highlights: [
      'Clean zone layout for Users -> Cloud/Edge -> Home Router -> LAN subnets',
      'Interactive Policy & ACL Blueprint mapping tagOwners, Grants, Tailscale SSH & Blocks',
      'Click peers or policy edges for slide-over details or Ping RTT probes',
    ],
    tryActionLabel: 'Inspect Reachability Matrix',
    tryActionId: 'open-tailmesh-matrix',
    icon: Network,
  },
  {
    id: 'audit',
    page: 'audit',
    badge: 'Posture Engine',
    title: 'Strictly Read-Only Security Audit',
    summary:
      'Inspects host firewalls, SSH authentication hardening, wildcard listeners, Docker socket safety, public port exposure & mesh isolation.',
    highlights: [
      'Zero config mutations — copyable remediation & verify commands only',
      '4-layer perimeter health strip + per-node Security Scorecards',
      'Drift timeline diffing (New vs. Resolved) & expiring risk acceptance',
    ],
    tryActionLabel: 'Run Simulated Audit',
    tryActionId: 'run-audit',
    icon: ShieldCheck,
  },
  {
    id: 'servers',
    page: 'servers',
    badge: 'Infrastructure',
    title: 'Servers, SMART Disks & Container Upgrades',
    summary:
      'Tracks NVMe/HDD utilization, timeout-guarded NFS mount probes (zero hung processes), and multi-host Docker image upgrade badges.',
    highlights: [
      'Separate Nodes & Storage view vs. cross-cluster Containers table',
      'Upgrade indicators integrated with What’s Up Docker (WUD)',
      'One-click jump from any container row straight to live Logs',
    ],
    tryActionLabel: 'Switch to Containers Tab',
    tryActionId: 'open-containers',
    icon: HardDrive,
  },
  {
    id: 'files',
    page: 'files',
    badge: 'Safe SFTP',
    title: 'Hardened Multi-Host File Explorer',
    summary:
      'Browse configs, Compose stacks, and logs across nodes over SFTP/SSH with strict realpath traversal checks, timeouts, and .env reveal confirmation.',
    highlights: [
      'Explicit confirmation before previewing sensitive files (.env, keys)',
      'Size-capped syntax/image previews with 7s hung-NFS timeout guardrails',
      'Read-only mode cleanly locks uploads while keeping read navigation intact',
    ],
    icon: FolderOpen,
  },
  {
    id: 'terminals',
    page: 'terminals',
    badge: 'Operations',
    title: 'In-Browser SSH & Live Container Logs',
    summary:
      'Multi-tab xterm.js SSH terminals and Docker log streaming (Dozzle / socket), with deterministic output redaction when Privacy Mode is enabled.',
    highlights: [
      'Docked bottom drawer or full-page workspace with fullscreen shortcut',
      'Live simulated shell ready here — try typing help or tailscale status',
      'Honors READ_ONLY=true, optional Terminal PIN & idle SSH timeout',
    ],
    tryActionLabel: 'Open Simulated SSH Shell',
    tryActionId: 'open-demo-shell',
    icon: Terminal,
  },
  {
    id: 'privacy',
    page: 'overview',
    badge: 'Share Safely',
    title: 'One-Click Privacy Mode (⌘⇧P)',
    summary:
      'Screenshot or stream your homelab safely: deterministically masks real IPs into RFC 5737/6598/3849 synthetic ranges, hides DERP codes, hostnames, and links.',
    highlights: [
      'Redacts every view, Flow tooltip, link target, shell & JSON export',
      '4 Liquid Glass themes (Graphite, Obsidian, Warm Carbon, Frost White) via Settings',
      'Self-host via Docker Compose, optional SOPS/age secrets & Socket Proxy',
    ],
    tryActionLabel: 'Toggle Privacy Mode (⌘⇧P)',
    tryActionId: 'toggle-privacy',
    icon: EyeOff,
  },
];

interface DemoTourGuideProps {
  open: boolean;
  minimized?: boolean;
  hideMinimizedDock?: boolean;
  stepIndex: number;
  privacyEnabled: boolean;
  repoUrl?: string;
  onSelectStep: (idx: number) => void;
  onTryAction: (actionId: NonNullable<TourStep['tryActionId']>) => void;
  onToggleMinimize?: () => void;
  onClose: () => void;
}

export const DemoTourGuide: React.FC<DemoTourGuideProps> = ({
  open,
  minimized = false,
  hideMinimizedDock = false,
  stepIndex,
  privacyEnabled,
  repoUrl = PROJECT_REPO_URL,
  onSelectStep,
  onTryAction,
  onToggleMinimize,
  onClose,
}) => {
  const safeIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, stepIndex));
  const step = useMemo(() => TOUR_STEPS[safeIndex], [safeIndex]);
  const swipeOriginRef = React.useRef<{ x: number; y: number } | null>(null);

  if (!open || !step) return null;

  const Icon = step.icon;
  const isFirst = safeIndex === 0;
  const isLast = safeIndex === TOUR_STEPS.length - 1;
  const actionLabel =
    step.tryActionId === 'toggle-privacy' && privacyEnabled
      ? 'Disable Privacy Mode (Unmask)'
      : step.tryActionLabel;

  const handleTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    const touch = e.touches[0];
    if (touch) swipeOriginRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    const start = swipeOriginRef.current;
    swipeOriginRef.current = null;
    if (!start) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    if (dx < 0 && !isLast) onSelectStep(safeIndex + 1);
    if (dx > 0 && !isFirst) onSelectStep(safeIndex - 1);
  };

  if (minimized) {
    return (
      <aside
        aria-label="Interactive feature tour (minimized)"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className={`${
          hideMinimizedDock ? 'hidden lg:block ' : ''
        }fixed bottom-[calc(4.35rem+env(safe-area-inset-bottom,0px))] inset-x-3 mx-auto max-w-md lg:inset-x-auto lg:left-auto lg:right-4 lg:bottom-4 lg:w-[392px] z-[45] liquid-glass rounded-2xl px-2.5 py-2 shadow-2xl shadow-black/45 animate-modal-in`}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onToggleMinimize}
            aria-label="Expand interactive tour"
            className="flex flex-1 min-w-0 items-center gap-2.5 text-left rounded-xl py-0.5 pr-1 cursor-pointer active:opacity-80"
          >
            <span className="surface-chip flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)]">
              <Icon className="w-4 h-4 ink-1" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[10.5px] font-mono uppercase tracking-wider ink-3">
                <span className="badge-sky rounded-md border px-1.5 py-0.5 font-semibold leading-none">
                  {safeIndex + 1}/{TOUR_STEPS.length}
                </span>
                <span className="truncate">{step.badge}</span>
              </span>
              <span className="block truncate text-[13px] font-semibold tracking-tight ink-1">
                {step.title}
              </span>
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={isFirst}
              onClick={() => onSelectStep(safeIndex - 1)}
              aria-label="Previous tour step"
              className="surface-chip inline-flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 disabled:opacity-35 cursor-pointer disabled:cursor-default"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => (isLast ? onClose() : onSelectStep(safeIndex + 1))}
              aria-label={isLast ? 'Finish interactive tour' : 'Next tour step'}
              className="liquid-pill inline-flex h-8 w-8 items-center justify-center rounded-xl ink-1 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            {onToggleMinimize && (
              <button
                type="button"
                onClick={onToggleMinimize}
                aria-label="Expand tour guide"
                title="Expand tour details"
                className="surface-chip inline-flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close interactive tour"
              title="Close tour"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl ink-3 hover:ink-1 hover:bg-[var(--surface-chip-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Interactive feature tour"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="fixed bottom-[calc(4.35rem+env(safe-area-inset-bottom,0px))] inset-x-3 mx-auto max-w-[400px] lg:inset-x-auto lg:left-auto lg:bottom-4 lg:right-4 lg:w-[388px] z-[45] liquid-glass rounded-3xl p-4 shadow-2xl shadow-black/55 animate-modal-in"
    >
      {/* Top row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="surface-chip flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)]">
            <Icon className="w-4 h-4 ink-1" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[10.5px] font-mono uppercase tracking-wider ink-3">
              <span className="badge-sky rounded-md border px-1.5 py-0.5 font-semibold leading-none">
                Tour {safeIndex + 1}/{TOUR_STEPS.length}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{step.badge}</span>
            </div>
            <h2 className="mt-0.5 truncate text-[15px] font-semibold tracking-tight ink-1">
              {step.title}
            </h2>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onToggleMinimize && (
            <button
              type="button"
              onClick={onToggleMinimize}
              title="Minimize tour to compact dock"
              aria-label="Minimize interactive tour"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl ink-3 hover:ink-1 hover:bg-[var(--surface-chip-hover)] cursor-pointer"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Close tour (reopen anytime from the top bar or More menu)"
            aria-label="Close interactive tour"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl ink-3 hover:ink-1 hover:bg-[var(--surface-chip-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Step progress segmented bar */}
      <div className="mt-3 flex items-center gap-1" role="tablist" aria-label="Tour steps">
        {TOUR_STEPS.map((s, idx) => (
          <button
            key={s.id}
            type="button"
            onClick={() => onSelectStep(idx)}
            title={`${idx + 1}. ${s.title}`}
            aria-label={`Jump to step ${idx + 1}: ${s.title}`}
            className="flex-1 py-1.5 -my-1 cursor-pointer group"
          >
            <span
              className={`block h-1.5 w-full rounded-full transition ${
                idx === safeIndex
                  ? 'bg-[#4f8ee8]'
                  : idx < safeIndex
                    ? 'bg-emerald-500/65 group-hover:bg-emerald-500/90'
                    : 'bg-[var(--surface-border-strong)] group-hover:bg-[var(--ink-3)]'
              }`}
            />
          </button>
        ))}
      </div>

      {/* Scrollable Explanation body on compact mobile screens */}
      <div className="mt-2.5 max-h-[34dvh] sm:max-h-none overflow-y-auto scroll-pane pr-0.5">
        <p className="text-[12.5px] leading-relaxed ink-2">{step.summary}</p>

        <ul className="mt-2.5 space-y-1.5 text-[11.5px] ink-2">
          {step.highlights.map((item) => (
            <li key={item} className="flex items-start gap-2 leading-snug">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/80" />
              <span>{item}</span>
            </li>
          ))}
        </ul>

        {/* Interactive Try-It + Repo CTA */}
        {(step.tryActionId || isLast) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {step.tryActionId && actionLabel && (
              <button
                type="button"
                onClick={() => onTryAction(step.tryActionId!)}
                className="liquid-pill inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ink-1 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 ink-2" />
                {actionLabel}
              </button>
            )}
            {isLast && (
              <a
                href={repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="surface-chip inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ink-1 cursor-pointer"
              >
                <Compass className="w-3.5 h-3.5 text-emerald-500" />
                Deploy on GitHub
                <ExternalLink className="w-3 h-3 ink-3" />
              </a>
            )}
          </div>
        )}
      </div>

      {/* Navigation Footer */}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2.5">
        <button
          type="button"
          onClick={onClose}
          className="min-h-[34px] px-1 text-xs font-medium ink-3 hover:ink-1 cursor-pointer"
        >
          {isLast ? 'Finish Tour' : 'Explore Freely'}
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isFirst}
            onClick={() => onSelectStep(safeIndex - 1)}
            className="surface-chip inline-flex min-h-[36px] items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium ink-2 hover:ink-1 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Prev
          </button>
          <button
            type="button"
            onClick={() => (isLast ? onClose() : onSelectStep(safeIndex + 1))}
            className="liquid-pill inline-flex min-h-[36px] items-center gap-1 rounded-xl px-3.5 py-1.5 text-xs font-semibold ink-1 cursor-pointer"
          >
            {isLast ? 'Done' : 'Next'}
            {!isLast && <ArrowRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </aside>
  );
};
