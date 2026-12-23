import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Download,
  Expand,
  ExternalLink,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  ScrollText,
  Search,
  Server,
  Shrink,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { usePrivacy } from '../utils/privacy';
import { buildWsUrl } from '../utils/wsUrl';
import { GlassSelect } from './GlassSelect';

// xterm.js is the single largest dependency; load it only when an SSH tab is opened.
const SshTerminalPane = React.lazy(() => import('./SshTerminalPane'));

export type DrawerTab =
  | {
      id: string;
      kind: 'ssh';
      serverId: string;
      serverName: string;
      sshTarget?: string;
    }
  | {
      id: string;
      kind: 'logs';
      serverId: string;
      containerName: string;
    };

export const ContainerLogsPane: React.FC<{
  tab: Extract<DrawerTab, { kind: 'logs' }>;
  active: boolean;
  dozzleUrl?: string;
  staticMode?: boolean;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}> = ({ tab, active, dozzleUrl, staticMode = false, isFullscreen = false, onToggleFullscreen }) => {
  const privacy = usePrivacy();
  const [lines, setLines] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState('');
  const [source, setSource] = useState('connecting...');
  const [tail, setTail] = useState(200);
  const pausedRef = useRef(false);
  const logBodyRef = useRef<HTMLDivElement | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);

  pausedRef.current = paused;

  useEffect(() => {
    setLines([]);
    if (staticMode) {
      setSource('demo-stream');
      const iso = () => new Date().toISOString();
      const seed = [
        `${iso()} INFO  [${tab.containerName}] worker pool initialized (4 threads)`,
        `${iso()} INFO  [${tab.containerName}] bound HTTP health endpoint /api/health`,
        `${iso()} INFO  [${tab.containerName}] peer mesh verified on 100.64.0.10`,
        `${iso()} INFO  [${tab.containerName}] GET /api/health -> 200 OK (1.8ms)`,
        `${iso()} DEBUG [${tab.containerName}] telemetry cache refreshed (12 metrics)`,
        `${iso()} INFO  [${tab.containerName}] background scheduled check completed`,
      ];
      setLines(seed.slice(-tail));
      const iv = window.setInterval(() => {
        if (pausedRef.current) return;
        const nextLine = `${iso()} INFO  [${tab.containerName}] GET /healthz -> 200 OK (1.4ms) peer=100.64.0.20`;
        setLines((prev) => {
          const next = [...prev, nextLine];
          return next.length > 1500 ? next.slice(-1500) : next;
        });
      }, 2600);
      return () => {
        window.clearInterval(iv);
      };
    }

    let cancelled = false;
    let ws: WebSocket | null = null;

    const timer = setTimeout(() => {
      if (cancelled) return;
      ws = new WebSocket(
        buildWsUrl('/ws/logs', {
          serverId: tab.serverId,
          container: tab.containerName,
          tail,
        }),
      );

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            line?: string;
            source?: string;
            message?: string;
          };
          if (msg.type === 'status' && msg.source) {
            setSource(msg.source);
          } else if (msg.type === 'line' && msg.line) {
            if (!pausedRef.current) {
              setLines((prev) => {
                const next = [...prev, msg.line!];
                return next.length > 1500 ? next.slice(-1500) : next;
              });
            }
          } else if (msg.type === 'error' && msg.message) {
            setLines((prev) => [...prev, `[error] ${msg.message}`]);
            setSource('error');
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        setSource((prev) => (prev === 'error' ? prev : `${prev} · closed`));
      };
    }, 45);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [tab.serverId, tab.containerName, tail, staticMode]);

  const filteredLines = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) => l.toLowerCase().includes(q));
  }, [lines, filter]);

  useEffect(() => {
    if (!active || paused || !autoFollow) return;
    const el = logBodyRef.current;
    if (!el) return;
    // Scroll ONLY the internal log pane so the outer page/viewport never jumps on incoming lines
    el.scrollTop = el.scrollHeight;
  }, [filteredLines.length, active, paused, autoFollow]);

  const handleLogScroll = () => {
    const el = logBodyRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoFollow(distanceFromBottom < 40);
  };

  const jumpToLatest = () => {
    setAutoFollow(true);
    const el = logBodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  };

  const downloadLogs = () => {
    // Exports mirror what is on screen: with Privacy Mode on, lines and the filename are redacted.
    const lines = privacy.enabled ? filteredLines.map((line) => privacy.redactText(line)) : filteredLines;
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = privacy.enabled
      ? `${privacy.redactHostName(tab.serverId, tab.serverId)}-${tab.containerName}-redacted.log`
      : `${tab.serverId}-${tab.containerName}.log`;
    a.click();
    URL.revokeObjectURL(href);
  };

  return (
    <div className={active ? 'flex flex-1 min-h-0 flex-col' : 'hidden'}>
      {/* Two-row adaptive Logs Header: Identity + Actions, plus Search & Tail filter bar */}
      <div className="flex flex-col gap-2 px-3 py-2 text-[11px] border-b border-[var(--surface-border)] bg-[var(--surface-terminal-chrome)] shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="pill-ok inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium shrink-0">
              <span className={`h-1.5 w-1.5 rounded-full ${paused ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`} />
              {paused ? 'paused' : source}
            </span>
            <span className="font-mono font-semibold ink-1 truncate">
              {privacy.redactHostName(tab.serverId, tab.serverId)} / {tab.containerName}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className={`inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2.5 py-1 border cursor-pointer ${
                paused ? 'pill-ok' : 'surface-chip ink-1'
              }`}
            >
              {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
            <button
              type="button"
              onClick={() => setLines([])}
              className="surface-chip inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2.5 py-1 ink-2 hover:ink-1 cursor-pointer"
              title="Clear log buffer"
            >
              <Trash2 className="w-3 h-3" />
              <span className="hidden sm:inline">Clear</span>
            </button>
            <button
              type="button"
              onClick={downloadLogs}
              className="surface-chip inline-flex h-7 w-7 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
              title="Download visible logs"
              aria-label="Download logs"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
            {dozzleUrl && (
              <a
                {...privacy.linkProps(dozzleUrl)}
                title={privacy.enabled ? privacy.redactUrl(dozzleUrl) : dozzleUrl}
                className="surface-chip inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2.5 py-1 ink-2 hover:ink-1"
              >
                <span className="hidden sm:inline">Dozzle</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {onToggleFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                className="surface-chip inline-flex h-7 w-7 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
                title={isFullscreen ? 'Exit fullscreen (⌘⇧F)' : 'Fullscreen logs (⌘⇧F)'}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen logs'}
              >
                {isFullscreen ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter log lines..."
              aria-label="Filter log lines"
              className="surface-chip w-full rounded-xl pl-8 pr-7 py-1 text-[11.5px] ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--surface-border-strong)]"
            />
            {filter && (
              <button
                type="button"
                onClick={() => setFilter('')}
                aria-label="Clear log filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 ink-3 hover:ink-1 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <GlassSelect
            size="sm"
            menuAlign="right"
            className="w-28"
            ariaLabel="Log tail line count"
            value={String(tail)}
            onChange={(val) => setTail(Number(val))}
            options={[
              { value: '100', label: '100 lines' },
              { value: '200', label: '200 lines' },
              { value: '500', label: '500 lines' },
            ]}
          />
          <span className="surface-chip rounded-xl px-2.5 py-1 font-mono text-[10.5px] ink-3 tabular-nums">
            {filter ? `${filteredLines.length}/${lines.length}` : `${lines.length} lines`}
          </span>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={logBodyRef}
          onScroll={handleLogScroll}
          className={`scroll-pane flex-1 min-h-0 overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed bg-[#0b0c10] ${
            isFullscreen ? 'pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]' : ''
          }`}
        >
          {filteredLines.length === 0 ? (
            <div className="text-zinc-500">
              {filter ? 'No log lines match your filter.' : 'Waiting for log output...'}
            </div>
          ) : (
            filteredLines.map((line, idx) => {
              const lower = line.toLowerCase();
              const colorClass =
                lower.includes('error') || lower.includes('fatal')
                  ? 'text-rose-300'
                  : lower.includes('warn')
                    ? 'text-amber-300'
                    : lower.includes('debug')
                      ? 'text-zinc-500'
                      : 'text-zinc-200';
              return (
                <div key={idx} className={`whitespace-pre-wrap break-all ${colorClass}`}>
                  {privacy.enabled ? privacy.redactText(line) : line}
                </div>
              );
            })
          )}
        </div>
        {!autoFollow && !paused && filteredLines.length > 0 && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="liquid-glass absolute bottom-3 right-3 inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 shadow-xl cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5 text-emerald-400" />
            Latest
          </button>
        )}
      </div>
    </div>
  );
};

interface WorkspaceDrawerProps {
  tabs: DrawerTab[];
  activeTabId: string | null;
  open: boolean;
  fullPage?: boolean;
  embeddedDocked?: boolean;
  readOnly?: boolean;
  staticMode?: boolean;
  servers: SanitizedServerConfig[];
  hosts?: Record<string, HostTelemetry>;
  pinRequired: boolean;
  dozzleUrl?: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onToggleOpen: () => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
}

export const WorkspaceDrawer: React.FC<WorkspaceDrawerProps> = ({
  tabs,
  activeTabId,
  open,
  fullPage = false,
  embeddedDocked = false,
  readOnly = false,
  staticMode = false,
  servers,
  hosts = {},
  pinRequired,
  dozzleUrl,
  onSelectTab,
  onCloseTab,
  onToggleOpen,
  onOpenTerminal,
}) => {
  const privacy = usePrivacy();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewportMetrics, setViewportMetrics] = useState<{
    height: number;
    width: number;
    keyboardOpen: boolean;
  } | null>(null);
  const [pin, setPin] = useState(() => sessionStorage.getItem('homelab_pin') || '');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [unlocked, setUnlocked] = useState(
    () => !pinRequired || Boolean(sessionStorage.getItem('homelab_pin')),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewport = () => {
      const vv = window.visualViewport;
      const height = vv ? vv.height : window.innerHeight;
      const width = window.innerWidth;
      const keyboardOpen = vv ? window.innerHeight - vv.height > 120 : false;
      setViewportMetrics({ height, width, keyboardOpen });
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
    };
  }, []);

  useEffect(() => {
    if (!pinRequired) setUnlocked(true);
  }, [pinRequired]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        if (open || fullPage || isFullscreen) {
          e.preventDefault();
          setIsFullscreen((cur) => !cur);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, fullPage, isFullscreen]);

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const needsPin = activeTab?.kind === 'ssh' && pinRequired && !unlocked;
  const layoutKey = `${open}-${expanded}-${isFullscreen}-${fullPage}-${activeTab?.id}`;

  const bodyDynamicStyle: React.CSSProperties | undefined = useMemo(() => {
    if (isFullscreen || !fullPage || !viewportMetrics) return undefined;
    const isDesktop = viewportMetrics.width >= 1024;
    const chromeOffset = isDesktop
      ? 156
      : viewportMetrics.keyboardOpen
        ? 112
        : 204;
    return {
      height: `${Math.max(200, Math.round(viewportMetrics.height - chromeOffset))}px`,
    };
  }, [isFullscreen, fullPage, viewportMetrics]);

  if (tabs.length === 0 && !fullPage) return null;

  // Viewport CSS fullscreen keeps Escape mapped cleanly to the SSH PTY (vim/htop/less)
  const toggleFullscreen = () => {
    setIsFullscreen((cur) => !cur);
  };

  const verifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError('');
    try {
      const res = await fetch('/api/pin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinInput }),
      });
      const data = (await res.json()) as { valid: boolean };
      if (data.valid) {
        sessionStorage.setItem('homelab_pin', pinInput);
        setPin(pinInput);
        setUnlocked(true);
      } else {
        setPinError('Incorrect terminal PIN');
      }
    } catch {
      setPinError('Verification failed');
    }
  };

  const heightClass = isFullscreen
    ? 'flex-1 min-h-0'
    : fullPage
      ? 'h-[calc(100dvh-204px-env(safe-area-inset-bottom,0px))] lg:h-[calc(100dvh-160px)] min-h-[240px]'
      : expanded
        ? 'h-[48dvh] max-h-[48dvh]'
        : 'h-[260px] max-h-[260px]';

  const sshServers = servers.filter((s) => s.sshEnabled);

  const cardShell = (
    <div
      ref={rootRef}
      style={
        isFullscreen && viewportMetrics
          ? { height: `${Math.round(viewportMetrics.height)}px` }
          : undefined
      }
      className={
        isFullscreen
          ? 'fixed inset-0 z-[100] flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-canvas)]'
          : `liquid-glass pointer-events-auto flex flex-col overflow-hidden rounded-3xl shadow-2xl ${
              fullPage ? '' : 'max-h-[75dvh]'
            }`
      }
    >
      {/* Subtle grab handle on docked mobile drawer when open */}
      {!fullPage && !isFullscreen && open && (
        <div
          onClick={onToggleOpen}
          className="lg:hidden flex justify-center pt-2 pb-0.5 bg-[var(--surface-panel-header)] cursor-pointer"
        >
          <div className="h-1 w-9 rounded-full bg-[var(--surface-border-strong)]" />
        </div>
      )}

      {/* Unified Window Chrome & Session Tab Bar */}
      <div
        className={`flex items-center justify-between gap-2 px-3 py-2 sm:px-4 border-b border-[var(--surface-border)] bg-[var(--surface-panel-header)] backdrop-blur-md shrink-0 ${
          isFullscreen ? 'pt-[max(0.5rem,env(safe-area-inset-top,0px))]' : ''
        }`}
      >
        <div className="flex flex-1 min-w-0 items-center gap-1.5 overflow-x-auto scrollbar-none">
          {tabs.length === 0 ? (
            <div className="flex items-center gap-2.5 py-0.5">
              <div className="surface-chip flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)]">
                <Terminal className="w-3.5 h-3.5 ink-1" />
              </div>
              <div className="min-w-0">
                <span className="text-xs sm:text-sm font-semibold tracking-tight ink-1">
                  Terminals & Operations
                </span>
                <span className="ml-2 hidden sm:inline font-mono text-[11px] ink-3">
                  {sshServers.length} SSH host{sshServers.length === 1 ? '' : 's'} ready
                </span>
              </div>
            </div>
          ) : (
            tabs.map((tab) => {
              const isActive = (open || fullPage || isFullscreen) && activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  onClick={() => {
                    onSelectTab(tab.id);
                    if (!open && !fullPage) onToggleOpen();
                  }}
                  className={`group flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 min-h-[30px] text-xs cursor-pointer transition shrink-0 border ${
                    isActive
                      ? 'liquid-pill ink-1'
                      : 'surface-chip ink-2 hover:ink-1'
                  }`}
                >
                  {tab.kind === 'ssh' ? (
                    <Terminal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <ScrollText className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  )}
                  <span className="font-medium font-mono text-[11.5px]">
                    {tab.kind === 'ssh'
                      ? `ssh:${privacy.redactHostName(tab.serverId, tab.serverName)}`
                      : `logs:${tab.containerName}`}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className="rounded-md p-0.5 ink-3 hover:ink-1 cursor-pointer"
                    aria-label="Close tab"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}

          {(fullPage || isFullscreen) && tabs.length > 0 && !readOnly && sshServers.length > 0 && (
            <div className="flex items-center gap-1 pl-2 ml-1 border-l border-[var(--surface-border)] shrink-0">
              {sshServers.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onOpenTerminal(s)}
                  className="surface-chip rounded-xl px-2.5 py-1 min-h-[30px] text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  + {privacy.redactHostName(s.id, s.name)}
                </button>
              ))}
            </div>
          )}
        </div>

        {!fullPage && (
          <div className="flex items-center gap-1 shrink-0">
            {open && !isFullscreen && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="surface-chip inline-flex h-8 items-center gap-1 rounded-xl px-2.5 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                title="Toggle fullscreen (⌘⇧F / Ctrl⇧F; Esc stays mapped to terminal)"
              >
                <Expand className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Fullscreen</span>
              </button>
            )}
            {!isFullscreen && open && (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className="surface-chip inline-flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
                title={expanded ? 'Compact drawer' : 'Tall drawer'}
                aria-label={expanded ? 'Compact drawer' : 'Tall drawer'}
              >
                {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
            )}
            {!isFullscreen && (
              <button
                type="button"
                onClick={onToggleOpen}
                className="surface-chip inline-flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
                title={open ? 'Minimize drawer' : 'Expand drawer'}
                aria-label={open ? 'Minimize drawer' : 'Expand drawer'}
              >
                {open ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Body */}
      {(open || fullPage || isFullscreen) && (
        <div
          style={bodyDynamicStyle}
          className={`flex flex-col min-h-0 ${bodyDynamicStyle ? '' : heightClass}`}
        >
          {tabs.length === 0 ? (
            <div className="scroll-pane flex flex-1 flex-col items-center justify-start sm:justify-center gap-5 p-4 sm:p-8 overflow-y-auto">
              <div className="flex flex-col items-center text-center max-w-lg space-y-2 pt-2 sm:pt-0">
                <div className="surface-chip flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--surface-border)] shadow-lg">
                  <Terminal className="w-6 h-6 ink-1" />
                </div>
                <h2 className="text-base sm:text-lg font-semibold tracking-tight ink-1">
                  {readOnly
                    ? 'Interactive SSH Disabled (Read-Only Mode)'
                    : sshServers.length > 0
                      ? 'Launch an Interactive Shell Session'
                      : 'No SSH Hosts Enabled'}
                </h2>
                <p className="text-xs sm:text-[13px] ink-2 leading-relaxed">
                  {readOnly
                    ? 'SSH terminals are disabled by READ_ONLY=true. You can still stream live container logs from Apps or Servers & Disks.'
                    : sshServers.length > 0
                      ? 'Select any host below to spin up a multi-tab xterm.js PTY session with optional output IP masking and fullscreen focus.'
                      : 'Enable ssh.enabled: true on a server in config.yaml to launch browser SSH sessions, or open container logs from Apps or Servers.'}
                </p>
              </div>

              {!readOnly && sshServers.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 w-full max-w-4xl">
                  {sshServers.map((s) => {
                    const telemetry = hosts[s.id];
                    const online = telemetry?.online;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onOpenTerminal(s)}
                        className="liquid-glass-subtle card-interactive rounded-2xl p-4 text-left flex flex-col justify-between gap-3.5 cursor-pointer"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`h-2 w-2 rounded-full shrink-0 ${
                                  online ? 'bg-emerald-400' : 'bg-amber-400/70'
                                }`}
                              />
                              <span className="truncate text-sm font-semibold ink-1">
                                {privacy.redactHostName(s.id, s.name)}
                              </span>
                            </div>
                            <span className="surface-chip rounded-lg px-2 py-0.5 font-mono text-[10px] ink-3 shrink-0">
                              {s.arch || 'ssh'}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 font-mono text-[11px] ink-2">
                            <Server className="w-3.5 h-3.5 ink-3 shrink-0" />
                            <span className="truncate">{privacy.redactIp(s.tailscaleIp)}</span>
                          </div>

                          {telemetry && telemetry.cpuPercent !== undefined && (
                            <div className="flex items-center gap-2 text-[11px] font-mono ink-3 tabular-nums">
                              <span>CPU {telemetry.cpuPercent.toFixed(0)}%</span>
                              <span>·</span>
                              <span>
                                RAM{' '}
                                {telemetry.memoryTotalGb
                                  ? `${Math.round((telemetry.memoryUsedGb / telemetry.memoryTotalGb) * 100)}%`
                                  : '—'}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between border-t border-[var(--surface-border)] pt-2.5">
                          <span className="text-[11px] font-medium ink-3 truncate">{s.os || 'Linux Host'}</span>
                          <span className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold ink-1">
                            Connect
                            <ArrowUpRight className="w-3 h-3" />
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="surface-chip hidden sm:inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] ink-3">
                <span>Tip: Stream container logs anytime from Apps or Servers · Fullscreen via ⌘⇧F</span>
              </div>
            </div>
          ) : needsPin ? (
            <form
              onSubmit={verifyPin}
              className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <div className="surface-chip flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--surface-border)]">
                <Lock className="w-5 h-5 ink-1" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold ink-1">Terminal Access Locked</p>
                <p className="text-xs ink-3">Enter your Terminal PIN to open an interactive SSH session.</p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="PIN"
                  aria-label="SSH PIN"
                  inputMode="numeric"
                  className="surface-chip w-32 rounded-xl px-3 py-2 text-sm ink-1 text-center focus:outline-none focus:border-[var(--surface-border-strong)]"
                />
                <button
                  type="submit"
                  className="liquid-pill min-h-[38px] rounded-xl px-4 py-2 text-xs font-semibold ink-1 cursor-pointer"
                >
                  Unlock
                </button>
              </div>
              {pinError && <p className="text-xs text-rose-400">{pinError}</p>}
            </form>
          ) : (
            tabs.map((tab) =>
              tab.kind === 'ssh' ? (
                <React.Suspense
                  key={tab.id}
                  fallback={
                    <div
                      role="status"
                      className={`${activeTab?.id === tab.id ? 'flex' : 'hidden'} flex-1 items-center justify-center p-6 text-xs ink-3`}
                    >
                      Loading terminal…
                    </div>
                  }
                >
                  <SshTerminalPane
                    tab={tab}
                    active={activeTab?.id === tab.id}
                    pin={pin}
                    layoutKey={layoutKey}
                    staticMode={staticMode}
                    isFullscreen={isFullscreen}
                    onToggleFullscreen={toggleFullscreen}
                  />
                </React.Suspense>
              ) : (
                <ContainerLogsPane
                  key={tab.id}
                  tab={tab}
                  active={activeTab?.id === tab.id}
                  dozzleUrl={dozzleUrl}
                  staticMode={staticMode}
                  isFullscreen={isFullscreen}
                  onToggleFullscreen={toggleFullscreen}
                />
              ),
            )
          )}
        </div>
      )}
    </div>
  );

  if (isFullscreen) {
    return createPortal(cardShell, document.body);
  }

  if (fullPage) return cardShell;

  if (embeddedDocked) {
    return (
      <div
        className={`fixed inset-x-0 bottom-[calc(4.15rem+env(safe-area-inset-bottom,0px))] ${
          open ? 'z-[55]' : 'z-[35]'
        } px-3 pb-2 pointer-events-none lg:static lg:z-auto lg:shrink-0 lg:px-6 lg:pb-3 lg:pt-1 lg:pointer-events-auto`}
      >
        {cardShell}
      </div>
    );
  }

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-5xl px-3 sm:px-6 pb-3 pointer-events-none">
      {cardShell}
    </div>
  );
};
