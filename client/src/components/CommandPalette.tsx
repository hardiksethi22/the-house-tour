import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toSafeHref } from '../../../shared/url';
import {
  Compass,
  ExternalLink,
  FolderOpen,
  GitBranch,
  KeyRound,
  Palette,
  ScrollText,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  ContainerInfo,
  FlowGroupConfig,
  IntegrationsConfig,
  SanitizedServerConfig,
} from '../../../shared/types';
import type { NavPage } from '../app/navigation';
import { usePrivacy } from '../utils/privacy';
import type { CanonicalBackdropTheme } from './CozyBackdrop';
import { THEME_OPTIONS } from './SettingsModal';

function openExternal(rawUrl: string | undefined): void {
  const href = toSafeHref(rawUrl);
  if (href) window.open(href, '_blank', 'noopener,noreferrer');
}

interface CommandPaletteProps {
  open: boolean;
  readOnly?: boolean;
  tailmeshHasPolicy?: boolean;
  servers: SanitizedServerConfig[];
  apps: AppConfig[];
  containers: ContainerInfo[];
  flows: FlowGroupConfig[];
  integrations: IntegrationsConfig;
  onClose: () => void;
  onNavigate: (page: NavPage) => void;
  onOpenTailmeshMatrix: () => void;
  onRunFullAudit: () => void;
  onOpenIntegrations: () => void;
  onSelectTheme: (theme: CanonicalBackdropTheme) => void;
  onOpenFlow: (flowId: string) => void;
  onOpenFiles: (server: SanitizedServerConfig) => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onStartTour?: () => void;
  onOpenGoblinEasterEgg: () => void;
}

type PaletteKind =
  | 'nav'
  | 'tailmesh'
  | 'audit'
  | 'settings'
  | 'theme'
  | 'flow'
  | 'files'
  | 'ssh'
  | 'app'
  | 'logs'
  | 'egg';

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  readOnly = false,
  tailmeshHasPolicy = false,
  servers,
  apps,
  containers,
  flows,
  integrations,
  onClose,
  onNavigate,
  onOpenTailmeshMatrix,
  onRunFullAudit,
  onOpenIntegrations,
  onSelectTheme,
  onOpenFlow,
  onOpenFiles,
  onOpenTerminal,
  onOpenLogs,
  onStartTour,
  onOpenGoblinEasterEgg,
}) => {
  const privacy = usePrivacy();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: Array<{
      id: string;
      kind: PaletteKind;
      title: string;
      subtitle: string;
      onRun: () => void;
    }> = [];

    const pages: Array<{ id: NavPage; label: string; desc: string }> = [
      { id: 'overview', label: 'Overview', desc: 'Dashboard summary & node health' },
      { id: 'apps', label: 'Apps', desc: 'Service launchpad & insights' },
      { id: 'flows', label: 'Flows', desc: 'Interactive architecture topology' },
      { id: 'tailmesh', label: 'Tailmesh', desc: 'Tailscale mesh topology, ACLs & peer ping' },
      { id: 'audit', label: 'Security Audit', desc: 'Multi-node posture audit & drift tracking' },
      { id: 'servers', label: 'Nodes & Disks', desc: 'Storage health & Docker containers' },
      { id: 'jobs', label: 'Jobs', desc: 'Scheduled systemd timers & cron jobs across servers' },
      { id: 'files', label: 'Files', desc: 'Browse server filesystems & configs' },
      { id: 'terminals', label: 'Terminals', desc: 'Full-page SSH & logs workspace' },
    ];

    list.push(
      {
        id: 'cmd-tailmesh-graph',
        kind: 'tailmesh',
        title: 'Open Tailmesh Graph',
        subtitle: 'Interactive WireGuard mesh peers, DERP relays & subnet zones',
        onRun: () => {
          onNavigate('tailmesh');
          onClose();
        },
      },
      ...(tailmeshHasPolicy
        ? [
            {
              id: 'cmd-tailmesh-matrix',
              kind: 'tailmesh' as PaletteKind,
              title: 'Open Tailmesh Reachability Matrix',
              subtitle: 'Inspect source -> destination ACL/grant ports & isolation checks',
              onRun: () => {
                onOpenTailmeshMatrix();
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-security-audit',
        kind: 'audit',
        title: 'Open Security Audit',
        subtitle: 'Inspect perimeter layers, node scorecards & findings',
        onRun: () => {
          onNavigate('audit');
          onClose();
        },
      },
      {
        id: 'cmd-run-security-audit',
        kind: 'audit',
        title: 'Run Full Security Audit',
        subtitle: 'Execute strictly read-only multi-node posture & isolation checks',
        onRun: () => {
          onRunFullAudit();
          onClose();
        },
      },
      {
        id: 'cmd-open-integrations',
        kind: 'settings',
        title: 'Open Integrations & API Keys',
        subtitle: 'Configure service tokens, inspect .env overrides & sync live telemetry',
        onRun: () => {
          onOpenIntegrations();
          onClose();
        },
      },
      ...(onStartTour
        ? [
            {
              id: 'cmd-start-tour',
              kind: 'egg' as PaletteKind,
              title: 'Start Interactive House Tour',
              subtitle: 'Step-by-step guided walkthrough of every dashboard feature',
              onRun: () => {
                onStartTour();
                onClose();
              },
            },
          ]
        : []),
    );

    pages.forEach((p) => {
      list.push({
        id: `nav-${p.id}`,
        kind: 'nav',
        title: `Go to ${p.label}`,
        subtitle: p.desc,
        onRun: () => {
          onNavigate(p.id);
          onClose();
        },
      });
    });

    flows.forEach((f) => {
      list.push({
        id: `flow-${f.id}`,
        kind: 'flow',
        title: `Flow: ${f.label}`,
        subtitle: f.description,
        onRun: () => {
          onOpenFlow(f.id);
          onClose();
        },
      });
    });

    servers.forEach((s) => {
      const dispName = privacy.redactHostName(s.id, s.name);
      const dispIp = privacy.redactIp(s.tailscaleIp);
      const consoleUrl = s.externalLinks?.consoleUrl || s.externalLinks?.casaosUrl;
      const consoleLabel =
        s.externalLinks?.consoleLabel || (s.externalLinks?.casaosUrl ? 'CasaOS' : 'Console');
      if (consoleUrl) {
        list.push({
          id: `console-${s.id}`,
          kind: 'app',
          title: `Open ${consoleLabel}: ${dispName}`,
          subtitle: `${privacy.redactUrl(consoleUrl)} · Host web UI`,
          onRun: () => {
            if (!privacy.enabled) {
              openExternal(consoleUrl);
            }
            onClose();
          },
        });
      }
      list.push({
        id: `files-${s.id}`,
        kind: 'files',
        title: `Browse files: ${dispName}`,
        subtitle: `${dispIp} · ${s.os}`,
        onRun: () => {
          onOpenFiles(s);
          onClose();
        },
      });
      if (!s.sshEnabled || readOnly) return;
      list.push({
        id: `ssh-${s.id}`,
        kind: 'ssh',
        title: `SSH into ${dispName}`,
        subtitle: `${privacy.redactText(s.sshTarget || dispIp)} · ${s.role}`,
        onRun: () => {
          onOpenTerminal(s);
          onClose();
        },
      });
    });

    const integrationItems: Array<{ id: string; label: string; url?: string }> = [
      { id: 'beszel', label: 'Beszel Metrics', url: integrations.beszelUrl },
      { id: 'dozzle', label: 'Dozzle Logs', url: integrations.dozzleUrl },
      { id: 'portainer', label: 'Portainer', url: integrations.portainerUrl },
      { id: 'kuma', label: 'Uptime Kuma', url: integrations.uptimeKumaUrl },
      { id: 'wud', label: 'What’s Up Docker (WUD)', url: integrations.wudUrl },
      { id: 'ntfy', label: 'ntfy Alerts', url: integrations.ntfyUrl },
    ];
    integrationItems.forEach((item) => {
      if (!item.url) return;
      const url = item.url;
      list.push({
        id: `int-${item.id}`,
        kind: 'app',
        title: `Open ${item.label}`,
        subtitle: privacy.redactUrl(url),
        onRun: () => {
          if (!privacy.enabled) {
            openExternal(url);
          }
          onClose();
        },
      });
    });

    apps.forEach((a) => {
      list.push({
        id: `app-${a.id}`,
        kind: 'app',
        title: `Open ${privacy.redactText(a.name)}`,
        subtitle: `${privacy.redactUrl(a.url)} · ${privacy.redactHostName(a.serverId, a.serverId)}`,
        onRun: () => {
          if (!privacy.enabled) {
            openExternal(a.url);
          }
          onClose();
        },
      });
    });

    containers.forEach((c) => {
      list.push({
        id: `logs-${c.id}`,
        kind: 'logs',
        title: `Logs: ${c.name}`,
        subtitle: `${privacy.redactHostName(c.serverId, c.serverId)} · ${privacy.redactText(c.image)}`,
        onRun: () => {
          onOpenLogs(c.serverId, c.name);
          onClose();
        },
      });
    });

    THEME_OPTIONS.forEach((t) => {
      list.push({
        id: `theme-${t.id}`,
        kind: 'theme',
        title: `Switch Theme: ${t.label}`,
        subtitle: t.description,
        onRun: () => {
          onSelectTheme(t.id);
          onClose();
        },
      });
    });

    list.push({
      id: 'egg-goblinmine',
      kind: 'egg',
      title: 'Goblinmine Homelab Diagram (Blueprint Easter Egg)',
      subtitle: 'Full interactive Goblinmine/homelab-diagram & live rack blueprint',
      onRun: () => {
        onOpenGoblinEasterEgg();
        onClose();
      },
    });

    if (!q) return list.slice(0, 14);
    return list
      .filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.subtitle.toLowerCase().includes(q),
      )
      .slice(0, 14);
  }, [
    query,
    servers,
    apps,
    containers,
    flows,
    integrations,
    readOnly,
    privacy,
    onNavigate,
    tailmeshHasPolicy,
    onOpenTailmeshMatrix,
    onRunFullAudit,
    onOpenIntegrations,
    onSelectTheme,
    onOpenFlow,
    onOpenFiles,
    onOpenTerminal,
    onOpenLogs,
    onStartTour,
    onOpenGoblinEasterEgg,
    onClose,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 backdrop-blur-xs pt-[max(3.5rem,env(safe-area-inset-top,0px))] sm:pt-20 px-3 sm:px-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div
        className="liquid-glass animate-modal-in w-full max-w-xl overflow-hidden rounded-3xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-white/10 px-4 py-3">
          <Search className="w-4 h-4 ink-2 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && items[selectedIndex]) {
                e.preventDefault();
                items[selectedIndex].onRun();
              }
            }}
            placeholder="Jump to view, flow, SSH, app, theme..."
            aria-label="Search commands and destinations"
            className="w-full bg-transparent text-base sm:text-sm ink-1 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl ink-3 hover:ink-1 surface-chip cursor-pointer shrink-0"
            aria-label="Close search"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="scroll-pane max-h-[60dvh] sm:max-h-80 overflow-y-auto p-2 space-y-1">
          {items.length === 0 ? (
            <div className="p-6 text-center text-xs ink-3">No matching views, flows, apps, or logs</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={item.onRun}
                className={`flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-2 text-left transition cursor-pointer border ${
                  idx === selectedIndex ? 'bg-white/[0.08] border-white/15' : 'border-transparent hover:bg-white/[0.04]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.kind === 'nav' ? (
                    <Compass className="w-4 h-4 text-zinc-300 shrink-0" />
                  ) : item.kind === 'tailmesh' ? (
                    <Share2 className="w-4 h-4 text-emerald-300 shrink-0" />
                  ) : item.kind === 'audit' ? (
                    <ShieldAlert className="w-4 h-4 text-amber-300 shrink-0" />
                  ) : item.kind === 'settings' ? (
                    <KeyRound className="w-4 h-4 text-sky-300 shrink-0" />
                  ) : item.kind === 'theme' ? (
                    <Palette className="w-4 h-4 text-indigo-300 shrink-0" />
                  ) : item.kind === 'flow' ? (
                    <GitBranch className="w-4 h-4 text-zinc-300 shrink-0" />
                  ) : item.kind === 'files' ? (
                    <FolderOpen className="w-4 h-4 text-zinc-200 shrink-0" />
                  ) : item.kind === 'ssh' ? (
                    <Terminal className="w-4 h-4 text-zinc-200 shrink-0" />
                  ) : item.kind === 'logs' ? (
                    <ScrollText className="w-4 h-4 text-amber-300 shrink-0" />
                  ) : item.kind === 'egg' ? (
                    <Sparkles className="w-4 h-4 text-emerald-300 shrink-0" />
                  ) : (
                    <ExternalLink className="w-4 h-4 text-zinc-300 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold ink-1">{item.title}</div>
                    <div className="truncate text-[11px] ink-3 font-mono">{item.subtitle}</div>
                  </div>
                </div>
                <span className="surface-chip rounded-lg px-2 py-0.5 text-[10px] uppercase ink-2 shrink-0">
                  {item.kind}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
