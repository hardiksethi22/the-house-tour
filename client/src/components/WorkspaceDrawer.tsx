import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import {
  ArrowDown,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Download,
  Eraser,
  Expand,
  ExternalLink,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCw,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  Shrink,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { usePrivacy } from '../utils/privacy';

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

function buildWsUrl(pathname: string, params: Record<string, string | number | undefined>): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}${pathname}`);
  const demoParam = new URLSearchParams(window.location.search).get('demo');
  if (demoParam === '1') {
    url.searchParams.set('demo', '1');
  }
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

export const SshTerminalPane: React.FC<{
  tab: Extract<DrawerTab, { kind: 'ssh' }>;
  active: boolean;
  pin: string;
  layoutKey: string;
  staticMode?: boolean;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}> = ({ tab, active, pin, layoutKey, staticMode = false, isFullscreen = false, onToggleFullscreen }) => {
  const privacy = usePrivacy();
  const [maskOutput, setMaskOutput] = useState(true);
  const [ctrlActive, setCtrlActive] = useState(false);
  const privacyRef = useRef(privacy);
  const maskOutputRef = useRef(maskOutput);
  const ctrlActiveRef = useRef(ctrlActive);
  privacyRef.current = privacy;
  maskOutputRef.current = maskOutput;
  ctrlActiveRef.current = ctrlActive;

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const ensureOpenRef = useRef<(() => void) | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const demoInputRef = useRef<((data: string) => void) | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed' | 'error'>('connecting');
  const [fontSize, setFontSize] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 13 : 14,
  );
  const [sessionNonce, setSessionNonce] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    const wrapper = wrapperRef.current;
    if (!el) return;

    let disposed = false;
    let ws: WebSocket | null = null;
    let dataDispose: { dispose: () => void } | null = null;

    let opened = false;
    const ensureOpenAndFit = () => {
      if (disposed || !el.isConnected || el.offsetParent === null || el.clientWidth === 0 || el.clientHeight === 0) {
        return;
      }
      if (!opened) {
        opened = true;
        try {
          term.open(el);
        } catch {
          opened = false;
          return;
        }
      }
      try {
        fitAddon.fit();
        // Guard against 1-col horizontal wrapping overflow on narrow viewports/fonts
        const screenEl = el.querySelector('.xterm-screen') as HTMLElement | null;
        if (screenEl && screenEl.getBoundingClientRect().width > el.clientWidth + 0.5 && term.cols > 20) {
          term.resize(term.cols - 1, term.rows);
        }
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {
        // Ignore fit while renderer settles or element is hidden
      }
    };

    const term = new XTerm({
      cursorBlink: true,
      allowTransparency: true,
      fontSize,
      lineHeight: 1.25,
      fontFamily: 'SF Mono, JetBrains Mono, Menlo, monospace',
      theme: {
        background: '#0b0c10',
        foreground: '#e4e4e7',
        cursor: '#f4f4f5',
        selectionBackground: 'rgba(255, 255, 255, 0.18)',
        black: '#18181b',
        brightBlack: '#52525b',
        red: '#f87171',
        brightRed: '#fca5a5',
        green: '#4ade80',
        brightGreen: '#86efac',
        yellow: '#fbbf24',
        brightYellow: '#fde68a',
        blue: '#60a5fa',
        brightBlue: '#93c5fd',
        magenta: '#c084fc',
        brightMagenta: '#d8b4fe',
        cyan: '#2dd4bf',
        brightCyan: '#5eead4',
      },
      allowProposedApi: true,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    termRef.current = term;
    fitRef.current = fitAddon;
    ensureOpenRef.current = ensureOpenAndFit;

    const safeFit = ensureOpenAndFit;
    const initRaf = requestAnimationFrame(() => safeFit());

    const resizeObserver = new ResizeObserver(() => safeFit());
    resizeObserver.observe(el);
    if (wrapper) resizeObserver.observe(wrapper);

    const onViewportResize = () => safeFit();
    window.visualViewport?.addEventListener('resize', onViewportResize);
    void document.fonts?.ready.then(() => {
      if (!disposed) safeFit();
    });

    const disposeTermDeferred = () => {
      cancelAnimationFrame(initRaf);
      ensureOpenRef.current = null;
      // Wait two animation frames so xterm's internal Viewport.syncScrollArea rAF drains before teardown
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          try {
            term.dispose();
          } catch {
            // Ignore disposal race
          }
        });
      });
    };

    const applyCtrlModifier = (raw: string): string => {
      if (!ctrlActiveRef.current || raw.length !== 1) return raw;
      const code = raw.toUpperCase().charCodeAt(0);
      if (code >= 64 && code <= 95) {
        setCtrlActive(false);
        return String.fromCharCode(code - 64);
      }
      return raw;
    };

    setStatus('connecting');

    if (staticMode) {
      const hostLabel = privacyRef.current.enabled
        ? privacyRef.current.redactHostName(tab.serverId, tab.serverId)
        : tab.serverId;
      const promptStr = `\x1b[38;5;114mops@${hostLabel}\x1b[0m:\x1b[38;5;75m~\x1b[0m$ `;
      let lineBuf = '';

      const writeLine = (txt: string) => {
        const p = privacyRef.current;
        const safe = p.enabled && maskOutputRef.current ? p.redactText(txt) : txt;
        term.writeln(safe);
      };

      const runMockCommand = (cmdRaw: string) => {
        const cmd = cmdRaw.trim();
        if (!cmd) return;
        if (cmd === 'help' || cmd === '?') {
          writeLine('\x1b[1mInteractive Demo Shell — available commands:\x1b[0m');
          writeLine('  help             Show available commands');
          writeLine('  uname -a         Kernel & CPU architecture');
          writeLine('  uptime           System uptime & load averages');
          writeLine('  df -h            Disk & NFS mount utilization');
          writeLine('  docker ps        Running containers on this host');
          writeLine('  tailscale status WireGuard mesh peer transport state');
          writeLine('  ls               List files in ~/stacks');
          writeLine('  clear            Clear terminal screen');
          return;
        }
        if (cmd === 'clear') {
          term.clear();
          return;
        }
        if (cmd === 'whoami') {
          writeLine('ops');
          return;
        }
        if (cmd === 'uname -a') {
          writeLine(`Linux ${hostLabel} 6.8.0-49-generic #49-Ubuntu SMP PREEMPT_DYNAMIC x86_64 GNU/Linux`);
          return;
        }
        if (cmd === 'uptime') {
          writeLine(' 01:36:14 up 28 days, 14:22,  1 user,  load average: 0.31, 0.28, 0.24');
          return;
        }
        if (cmd === 'df -h') {
          writeLine('Filesystem            Size  Used Avail Use% Mounted on');
          writeLine('/dev/sda1             194G   46G  148G  24% /');
          writeLine('192.0.2.20:/srv/media 3.6T  2.1T  1.5T  59% /mnt/shared-storage');
          return;
        }
        if (cmd === 'ls' || cmd.startsWith('ls ')) {
          writeLine('compose.yaml  .env  caddy/  tailscale-acl.hujson  healthcheck.sh');
          return;
        }
        if (cmd === 'docker ps') {
          writeLine('CONTAINER ID   IMAGE                                        STATUS                   NAMES');
          writeLine('a41f92c810e2   ghcr.io/hardiksethi22/the-house-tour:latest  Up 4 days (healthy)      the-house-tour');
          writeLine('7b12c409e31a   caddy:2-alpine                               Up 6 days                caddy');
          writeLine('9e31a05f2d11   ghcr.io/immich-app/immich-server:latest      Up 6 days (healthy)      immich-server');
          return;
        }
        if (cmd === 'tailscale status') {
          writeLine('100.64.0.10  edge-proxy-01  ops@      linux   -');
          writeLine('100.64.0.20  home-node-01   tagged    linux   active; direct 203.0.113.20:41641, tx 1420980 rx 984210');
          writeLine('100.64.0.30  backup-nas-01  tagged    linux   active; relay "nyc", tx 44210 rx 89120');
          return;
        }
        if (cmd === 'exit') {
          writeLine('Demo shell session remains active — explore any view anytime.');
          return;
        }
        writeLine(`bash: ${cmd.split(/\s+/)[0]}: demo sandbox supports: help, uname -a, uptime, df -h, docker ps, tailscale status, ls, clear`);
      };

      const demoTimer = setTimeout(() => {
        if (disposed) return;
        safeFit();
        if (!opened) return;
        setStatus('connected');
        writeLine(`\x1b[38;5;245m[demo] Connected to simulated PTY on ${hostLabel} (100.64.0.10)\x1b[0m`);
        writeLine('\x1b[38;5;245m[demo] Type "help" or "tailscale status", then press Enter.\x1b[0m');
        term.write(promptStr);
        if (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
          term.focus();
        }
      }, 80);

      const handleDemoInput = (rawData: string) => {
        const data = applyCtrlModifier(rawData);
        if (data === '\t') {
          const matches = ['help', 'uname -a', 'uptime', 'df -h', 'docker ps', 'tailscale status', 'clear'].filter((c) =>
            c.startsWith(lineBuf),
          );
          if (matches.length === 1 && matches[0].length > lineBuf.length) {
            const rest = matches[0].slice(lineBuf.length);
            lineBuf += rest;
            term.write(rest);
          }
          return;
        }
        if (data.startsWith('\x1b')) {
          return;
        }
        for (const ch of data) {
          if (ch === '\r') {
            term.write('\r\n');
            const cmd = lineBuf;
            lineBuf = '';
            runMockCommand(cmd);
            term.write(promptStr);
          } else if (ch === '\x7f' || ch === '\b') {
            if (lineBuf.length > 0) {
              lineBuf = lineBuf.slice(0, -1);
              term.write('\b \b');
            }
          } else if (ch === '\x03') {
            lineBuf = '';
            term.write('^C\r\n' + promptStr);
          } else if (ch === '\x0c') {
            term.clear();
            term.write(promptStr + lineBuf);
          } else if (ch >= ' ') {
            lineBuf += ch;
            term.write(ch);
          }
        }
      };

      demoInputRef.current = handleDemoInput;
      dataDispose = term.onData(handleDemoInput);

      return () => {
        disposed = true;
        demoInputRef.current = null;
        clearTimeout(demoTimer);
        window.visualViewport?.removeEventListener('resize', onViewportResize);
        resizeObserver.disconnect();
        dataDispose?.dispose();
        disposeTermDeferred();
      };
    }

    const connectTimer = setTimeout(() => {
      if (disposed) return;
      safeFit();

      ws = new WebSocket(
        buildWsUrl('/ws/ssh', {
          serverId: tab.serverId,
          cols: Math.max(40, term.cols || 100),
          rows: Math.max(12, term.rows || 28),
          pin,
        }),
      );
      wsRef.current = ws;

      ws.onopen = () => safeFit();

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            data?: string;
            status?: string;
            message?: string;
          };
          if (msg.type === 'data' && msg.data) {
            const p = privacyRef.current;
            const safeData = p.enabled && maskOutputRef.current ? p.redactText(msg.data) : msg.data;
            term.write(safeData);
          } else if (msg.type === 'status') {
            if (msg.status === 'connected') {
              setStatus('connected');
              safeFit();
              if (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
                term.focus();
              }
            }
            if (msg.status === 'closed') setStatus('closed');
          } else if (msg.type === 'error') {
            setStatus('error');
            term.writeln(`\r\n\x1b[31m${msg.message || 'SSH Error'}\x1b[0m`);
          }
        } catch {
          // ignore
        }
      };

      ws.onerror = () => setStatus('error');
      ws.onclose = () => setStatus((prev) => (prev === 'error' ? 'error' : 'closed'));

      dataDispose = term.onData((rawData) => {
        const data = applyCtrlModifier(rawData);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
      });
    }, 45);

    return () => {
      disposed = true;
      clearTimeout(connectTimer);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      resizeObserver.disconnect();
      dataDispose?.dispose();
      ws?.close();
      disposeTermDeferred();
    };
  }, [tab.serverId, pin, sessionNonce, staticMode]);

  // Update xterm font size dynamically without dropping SSH session
  useEffect(() => {
    const el = containerRef.current;
    if (!termRef.current || !fitRef.current || !el) return;
    termRef.current.options.fontSize = fontSize;
    ensureOpenRef.current?.();
  }, [fontSize]);

  useEffect(() => {
    if (active && fitRef.current && termRef.current && containerRef.current) {
      const timer = setTimeout(() => {
        ensureOpenRef.current?.();
        const el = containerRef.current;
        if (!el || el.offsetParent === null || el.clientHeight === 0) return;
        if (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
          termRef.current?.focus();
        }
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [active, layoutKey]);

  const sendVirtualKey = (seq: string) => {
    if (staticMode) {
      demoInputRef.current?.(seq);
    } else if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: seq }));
    }
    if (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
      termRef.current?.focus();
    }
  };

  return (
    <div className={active ? 'flex flex-1 min-h-0 flex-col' : 'hidden'}>
      {/* Refined SSH Session Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] border-b border-[var(--surface-border)] bg-[var(--surface-terminal-chrome)]">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium shrink-0 ${
              status === 'connected'
                ? 'pill-ok'
                : status === 'connecting'
                  ? 'pill-warn'
                  : 'pill-err'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status === 'connected'
                  ? 'bg-emerald-400'
                  : status === 'connecting'
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-rose-400'
              }`}
            />
            {status}
          </span>
          <span className="font-mono font-medium ink-1 truncate">
            {privacy.enabled
              ? privacy.redactText(tab.sshTarget || privacy.redactHostName(tab.serverId, tab.serverName))
              : tab.sshTarget || tab.serverName}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {privacy.enabled && (
            <button
              type="button"
              onClick={() => setMaskOutput((m) => !m)}
              className={`inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2 py-0.5 text-[10.5px] border cursor-pointer ${
                maskOutput
                  ? 'pill-warn'
                  : 'surface-chip ink-2 hover:ink-1'
              }`}
              title="Mask IPv4/IPv6 addresses and hostnames in streamed terminal output"
            >
              IP Mask: {maskOutput ? 'On' : 'Off'}
            </button>
          )}
          <div className="surface-chip flex items-center gap-0.5 rounded-xl px-1 py-0.5">
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(11, s - 1))}
              className="inline-flex h-6 w-6 items-center justify-center rounded-lg ink-2 hover:ink-1 cursor-pointer"
              title="Decrease font size"
              aria-label="Decrease font size"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1 font-mono text-[10.5px] ink-2 tabular-nums">{fontSize}px</span>
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.min(20, s + 1))}
              className="inline-flex h-6 w-6 items-center justify-center rounded-lg ink-2 hover:ink-1 cursor-pointer"
              title="Increase font size"
              aria-label="Increase font size"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="surface-chip inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2 py-1 ink-2 hover:ink-1 cursor-pointer"
            title="Clear terminal buffer"
          >
            <Eraser className="w-3 h-3" />
            <span className="hidden sm:inline">Clear</span>
          </button>
          <button
            type="button"
            onClick={() => setSessionNonce((n) => n + 1)}
            className="surface-chip inline-flex min-h-[28px] items-center gap-1 rounded-xl px-2 py-1 ink-1 hover:brightness-110 cursor-pointer"
            title="Reconnect SSH session"
          >
            <RotateCw className="w-3 h-3" />
            <span className="hidden sm:inline">Reconnect</span>
          </button>
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="surface-chip inline-flex h-7 w-7 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
              title={isFullscreen ? 'Exit fullscreen (⌘⇧F)' : 'Fullscreen terminal (⌘⇧F)'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen terminal'}
            >
              {isFullscreen ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>
      {privacy.enabled && (
        <div className="flex items-center gap-2 border-b border-amber-400/20 bg-amber-500/10 px-3.5 py-1.5 text-[11px] text-amber-200">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            Privacy Mode active ({maskOutput ? 'IPv4/IPv6 output masking on' : 'IP output masking paused'}): live shell MOTD or command output may still reveal unredacted text.
          </span>
        </div>
      )}
      <div
        ref={wrapperRef}
        className="flex-1 min-h-0 min-w-0 flex overflow-hidden px-2.5 py-2 bg-[#0b0c10]"
      >
        <div ref={containerRef} className="flex-1 min-w-0 min-h-0 overflow-hidden" />
      </div>
      {/* Mobile touch ergonomics key bar (Prompt/Termius style) */}
      <div
        aria-label="Mobile terminal keys"
        className={`md:hidden flex items-center gap-1.5 overflow-x-auto scrollbar-none border-t border-white/10 bg-[#13141a] px-2.5 py-2 shrink-0 ${
          isFullscreen ? 'pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]' : ''
        }`}
      >
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            setCtrlActive(false);
            sendVirtualKey('\x1b');
          }}
          className="rounded-xl border border-white/15 bg-white/[0.08] px-3 py-1.5 min-h-[34px] font-mono text-xs font-medium text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] active:bg-white/20 shrink-0"
        >
          Esc
        </button>
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => sendVirtualKey('\t')}
          className="rounded-xl border border-white/15 bg-white/[0.08] px-3 py-1.5 min-h-[34px] font-mono text-xs font-medium text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] active:bg-white/20 shrink-0"
        >
          Tab
        </button>
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            setCtrlActive((v) => !v);
            if (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
              termRef.current?.focus();
            }
          }}
          aria-pressed={ctrlActive}
          className={`rounded-xl border px-3 py-1.5 min-h-[34px] font-mono text-xs font-medium shrink-0 transition ${
            ctrlActive
              ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/40'
              : 'border-white/15 bg-white/[0.08] text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] active:bg-white/20'
          }`}
        >
          Ctrl
        </button>
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            setCtrlActive(false);
            sendVirtualKey('\x03');
          }}
          title="Send Ctrl+C interrupt"
          className="rounded-xl border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5 min-h-[34px] font-mono text-xs font-medium text-rose-200 active:bg-rose-500/30 shrink-0"
        >
          ^C
        </button>
        {[
          { label: '↑', seq: '\x1b[A', title: 'Up arrow' },
          { label: '↓', seq: '\x1b[B', title: 'Down arrow' },
          { label: '←', seq: '\x1b[D', title: 'Left arrow' },
          { label: '→', seq: '\x1b[C', title: 'Right arrow' },
          { label: '|', seq: '|', title: 'Pipe' },
          { label: '/', seq: '/', title: 'Slash' },
          { label: '~', seq: '~', title: 'Tilde' },
          { label: '-', seq: '-', title: 'Dash' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            title={k.title}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendVirtualKey(k.seq)}
            className="rounded-xl border border-white/15 bg-white/[0.08] px-3 py-1.5 min-h-[34px] font-mono text-xs font-medium text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] active:bg-white/20 shrink-0"
          >
            {k.label}
          </button>
        ))}
      </div>
    </div>
  );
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
    const blob = new Blob([filteredLines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = `${tab.serverId}-${tab.containerName}.log`;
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
          <select
            value={tail}
            onChange={(e) => setTail(Number(e.target.value))}
            aria-label="Log tail line count"
            className="surface-chip min-h-[28px] rounded-xl px-2 py-1 text-[11px] ink-1 focus:outline-none"
          >
            <option value={100}>100 lines</option>
            <option value={200}>200 lines</option>
            <option value={500}>500 lines</option>
          </select>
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
                <SshTerminalPane
                  key={tab.id}
                  tab={tab}
                  active={activeTab?.id === tab.id}
                  pin={pin}
                  layoutKey={layoutKey}
                  staticMode={staticMode}
                  isFullscreen={isFullscreen}
                  onToggleFullscreen={toggleFullscreen}
                />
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
