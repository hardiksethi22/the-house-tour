import React, { useMemo } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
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
import type { NavPage } from '../App';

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
      'A Graphite-dark, config-driven command center unifying multi-host telemetry, apps, mesh networking, security auditing, storage, files, and SSH in one workspace.',
    highlights: [
      'Live multi-host CPU/RAM cards with Sparklines & Role badges',
      'Right Live Inspector with Host Consoles, Upgrades & Tailnet Mesh',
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
      'Monitors service reachability separately from API health (`healthy`, `basic`, `degraded`, `unreachable`, `offline`) and auto-discovers unmapped Docker containers.',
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
    title: 'Tailmesh Topology & Policy Matrix',
    summary:
      'Visualizes your live Tailscale overlay: Self, Direct P2P endpoints, DERP relays, subnet router zones, and declarative zero-trust isolation boundaries.',
    highlights: [
      'Clean zone layout for Users -> Cloud/Edge -> Home Router -> LAN subnets',
      'HuJSON ACL & Grants parser builds an interactive Reachability Matrix',
      'Click peers for slide-over details or run on-demand Ping RTT probes',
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
      'Inspects firewall/IPv6 rules, OpenSSH `sshd_config.d` first-match-wins precedence, wildcard listeners, Docker socket safety, public port exposure & mesh isolation.',
    highlights: [
      'Zero config mutations — copyable remediation & verify commands only',
      '4-layer perimeter health strip + per-node Security Scorecards',
      'Drift timeline diffing (`New` vs. `Resolved`) & expiring risk acceptance',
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
      'Tracks NVMe/HDD utilization, `timeout`-guarded NFS mount probes (zero hung processes), and multi-host Docker image upgrade badges.',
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
      'Browse configs, Compose stacks, and logs across nodes over SFTP/SSH with strict realpath traversal checks, timeouts, and `.env` reveal confirmation.',
    highlights: [
      'Explicit confirmation before previewing sensitive files (`.env`, keys)',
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
      'Multi-tab `xterm.js` SSH terminals and Docker log streaming (`Dozzle`/socket), with deterministic output redaction when Privacy Mode is enabled.',
    highlights: [
      'Docked bottom drawer or full-page workspace with fullscreen shortcut',
      'Live simulated shell ready here — try typing `help` or `tailscale status`',
      'Honors `READ_ONLY=true`, optional Terminal PIN & `SSH_IDLE_TIMEOUT_MS`',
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
      'Redacts every view, Flow tooltip, `<a href>` target, shell & JSON export',
      '3 dark themes (`Graphite`, `Obsidian`, `Warm Carbon`) via Sliders icon',
      'Self-host via Docker Compose, optional SOPS/age secrets & Socket Proxy',
    ],
    tryActionLabel: 'Toggle Privacy Mode (⌘⇧P)',
    tryActionId: 'toggle-privacy',
    icon: EyeOff,
  },
];

interface DemoTourGuideProps {
  open: boolean;
  stepIndex: number;
  privacyEnabled: boolean;
  repoUrl?: string;
  onSelectStep: (idx: number) => void;
  onTryAction: (actionId: NonNullable<TourStep['tryActionId']>) => void;
  onClose: () => void;
}

export const DemoTourGuide: React.FC<DemoTourGuideProps> = ({
  open,
  stepIndex,
  privacyEnabled,
  repoUrl = 'https://github.com/hardiksethi22/the-house-tour',
  onSelectStep,
  onTryAction,
  onClose,
}) => {
  const safeIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, stepIndex));
  const step = useMemo(() => TOUR_STEPS[safeIndex], [safeIndex]);

  if (!open || !step) return null;

  const Icon = step.icon;
  const isFirst = safeIndex === 0;
  const isLast = safeIndex === TOUR_STEPS.length - 1;
  const actionLabel =
    step.tryActionId === 'toggle-privacy' && privacyEnabled
      ? 'Disable Privacy Mode (Unmask)'
      : step.tryActionLabel;

  return (
    <aside
      aria-label="Interactive feature tour"
      className="fixed bottom-16 right-3 lg:bottom-4 lg:right-4 z-40 w-[372px] max-w-[calc(100vw-1.5rem)] rounded-2xl border border-white/[0.14] bg-[#101014]/95 p-4 shadow-2xl shadow-black/70 backdrop-blur-xl animate-modal-in"
    >
      {/* Top row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="surface-chip flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10">
            <Icon className="w-4 h-4 text-[#8dc7ff]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider ink-3">
              <span className="text-[#8dc7ff] font-semibold">
                Tour {safeIndex + 1}/{TOUR_STEPS.length}
              </span>
              <span>·</span>
              <span className="truncate">{step.badge}</span>
            </div>
            <h2 className="truncate text-[13.5px] font-semibold ink-1">{step.title}</h2>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Minimize tour (reopen anytime from the top bar)"
          aria-label="Close interactive tour"
          className="rounded-lg p-1 ink-3 hover:bg-white/[0.08] hover:ink-1 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Step progress dots */}
      <div className="mt-3 flex items-center gap-1" role="tablist" aria-label="Tour steps">
        {TOUR_STEPS.map((s, idx) => (
          <button
            key={s.id}
            type="button"
            onClick={() => onSelectStep(idx)}
            title={`${idx + 1}. ${s.title}`}
            aria-label={`Jump to step ${idx + 1}: ${s.title}`}
            className={`h-1.5 flex-1 rounded-full transition cursor-pointer ${
              idx === safeIndex
                ? 'bg-[#8dc7ff]'
                : idx < safeIndex
                  ? 'bg-emerald-400/50 hover:bg-emerald-400/80'
                  : 'bg-white/12 hover:bg-white/25'
            }`}
          />
        ))}
      </div>

      {/* Explanation */}
      <p className="mt-3 text-xs leading-relaxed ink-2">{step.summary}</p>

      <ul className="mt-2.5 space-y-1 text-[11px] ink-2">
        {step.highlights.map((item) => (
          <li key={item} className="flex items-start gap-1.5 leading-snug">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#7ac4a5]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>

      {/* Interactive Try-It + Repo CTA */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {step.tryActionId && actionLabel && (
          <button
            type="button"
            onClick={() => onTryAction(step.tryActionId!)}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-1 cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-[#8dc7ff]" />
            {actionLabel}
          </button>
        )}
        {isLast && (
          <a
            href={repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="surface-chip inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-1 hover:border-white/25"
          >
            <Compass className="w-3 h-3 text-emerald-300" />
            Deploy on GitHub
            <ExternalLink className="w-3 h-3 ink-3" />
          </a>
        )}
      </div>

      {/* Navigation Footer */}
      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2.5">
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] font-medium ink-3 hover:ink-1 cursor-pointer"
        >
          {isLast ? 'Finish Tour' : 'Explore Freely'}
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isFirst}
            onClick={() => onSelectStep(safeIndex - 1)}
            className="surface-chip inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            <ArrowLeft className="w-3 h-3" /> Prev
          </button>
          <button
            type="button"
            onClick={() => (isLast ? onClose() : onSelectStep(safeIndex + 1))}
            className="liquid-pill inline-flex items-center gap-1 rounded-xl px-3 py-1 text-[11px] font-semibold ink-1 cursor-pointer"
          >
            {isLast ? 'Done' : 'Next'}
            {!isLast && <ArrowRight className="w-3 h-3" />}
          </button>
        </div>
      </div>
    </aside>
  );
};
