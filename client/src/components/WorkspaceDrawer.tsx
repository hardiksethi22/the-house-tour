import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import {
  ChevronDown,
  ChevronUp,
  Download,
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
  ShieldAlert,
  Shrink,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { SanitizedServerConfig } from '../../../shared/types';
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

    const term = new XTerm({
      cursorBlink: true,
      allowTransparency: true,
      fontSize,
      lineHeight: 1.25,
      fontFamily: 'SF Mono, JetBrains Mono, Menlo, monospace',
      theme: {
        background: '#0c0c0e',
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
    term.open(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    const safeFit = () => {
      if (disposed || el.clientWidth === 0 || el.clientHeight === 0) return;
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
        // Ignore fit while hidden
      }
    };

    const resizeObserver = new ResizeObserver(() => safeFit());
    resizeObserver.observe(el);
    if (wrapper) resizeObserver.observe(wrapper);

    const onViewportResize = () => safeFit();
    window.visualViewport?.addEventListener('resize', onViewportResize);
    void document.fonts?.ready.then(() => {
      if (!disposed) safeFit();
    });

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
        setStatus('connected');
        writeLine(`\x1b[38;5;245m[demo] Connected to simulated PTY on ${hostLabel} (100.64.0.10)\x1b[0m`);
        writeLine('\x1b[38;5;245m[demo] Type "help" or "tailscale status", then press Enter.\x1b[0m');
        term.write(promptStr);
        term.focus();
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
        term.dispose();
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
              term.focus();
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
      term.dispose();
    };
  }, [tab.serverId, pin, sessionNonce, staticMode]);

  // Update xterm font size dynamically without dropping SSH session
  useEffect(() => {
    if (!termRef.current || !fitRef.current || !containerRef.current) return;
    termRef.current.options.fontSize = fontSize;
    if (containerRef.current.clientHeight > 0) {
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'resize',
            cols: termRef.current.cols,
            rows: termRef.current.rows,
          }),
        );
      }
    }
  }, [fontSize]);

  useEffect(() => {
    if (active && fitRef.current && termRef.current && containerRef.current) {
      const timer = setTimeout(() => {
        const el = containerRef.current;
        if (!el || el.clientHeight === 0) return;
        fitRef.current?.fit();
        const screenEl = el.querySelector('.xterm-screen') as HTMLElement | null;
        if (
          screenEl &&
          screenEl.getBoundingClientRect().width > el.clientWidth + 0.5 &&
          termRef.current &&
          termRef.current.cols > 20
        ) {
          termRef.current.resize(termRef.current.cols - 1, termRef.current.rows);
        }
        termRef.current?.focus();
        if (wsRef.current?.readyState === WebSocket.OPEN && termRef.current) {
          wsRef.current.send(
            JSON.stringify({
              type: 'resize',
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            }),
          );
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
    termRef.current?.focus();
  };

  return (
    <div className={active ? 'flex flex-1 min-h-0 flex-col' : 'hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-zinc-300 border-b border-white/10 bg-[#121215]">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${
              status === 'connected'
                ? 'bg-emerald-400'
                : status === 'connecting'
                  ? 'bg-amber-300 animate-pulse'
                  : 'bg-rose-400'
            }`}
          />
          <span className="font-mono text-white/95 truncate">
            {privacy.enabled
              ? privacy.redactText(tab.sshTarget || privacy.redactHostName(tab.serverId, tab.serverName))
              : tab.sshTarget || tab.serverName}
          </span>
          <span className="text-white/45 shrink-0">({status})</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {privacy.enabled && (
            <button
              type="button"
              onClick={() => setMaskOutput((m) => !m)}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] border cursor-pointer ${
                maskOutput
                  ? 'pill-warn'
                  : 'bg-white/10 border-white/15 text-zinc-300'
              }`}
              title="Mask IPv4/IPv6 addresses and hostnames in streamed terminal output"
            >
              IP Mask: {maskOutput ? 'On' : 'Off'}
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-lg bg-white/8 px-1 py-0.5 border border-white/10">
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(11, s - 1))}
              className="p-0.5 text-white/70 hover:text-white cursor-pointer"
              title="Decrease font size"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1 font-mono text-[10px] text-white/75">{fontSize}px</span>
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.min(20, s + 1))}
              className="p-0.5 text-white/70 hover:text-white cursor-pointer"
              title="Increase font size"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setSessionNonce((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-0.5 text-white/85 hover:bg-white/20 cursor-pointer"
          >
            <RotateCw className="w-3 h-3" />
            <span className="hidden sm:inline">Reconnect</span>
          </button>
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="inline-flex items-center justify-center rounded-lg bg-white/10 p-1 text-white/85 hover:bg-white/20 cursor-pointer"
              title={isFullscreen ? 'Exit fullscreen (⌘⇧F)' : 'Fullscreen terminal (⌘⇧F)'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen terminal'}
            >
              {isFullscreen ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>
      {privacy.enabled && (
        <div className="flex items-center gap-2 border-b border-amber-400/20 bg-amber-500/10 px-3 py-1 text-[10.5px] text-amber-200">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <span>
            Privacy Mode active ({maskOutput ? 'IPv4/IPv6 output masking on' : 'IP output masking paused'}): live shell MOTD or command output may still reveal unredacted text.
          </span>
        </div>
      )}
      <div
        ref={wrapperRef}
        className="flex-1 min-h-0 min-w-0 flex overflow-hidden px-2 py-1.5 bg-[#0c0c0e]"
      >
        <div ref={containerRef} className="flex-1 min-w-0 min-h-0 overflow-hidden" />
      </div>
      {/* Mobile touch ergonomics key bar */}
      <div
        aria-label="Mobile terminal keys"
        className="md:hidden flex items-center gap-1 overflow-x-auto scrollbar-none border-t border-white/10 bg-[#121215] px-2 py-1.5 shrink-0"
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setCtrlActive(false);
            sendVirtualKey('\x1b');
          }}
          className="rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-200 active:bg-white/20 shrink-0"
        >
          Esc
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => sendVirtualKey('\t')}
          className="rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-200 active:bg-white/20 shrink-0"
        >
          Tab
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setCtrlActive((v) => !v);
            termRef.current?.focus();
          }}
          aria-pressed={ctrlActive}
          className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium shrink-0 transition ${
            ctrlActive
              ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200'
              : 'border-white/15 bg-white/8 text-zinc-200 active:bg-white/20'
          }`}
        >
          Ctrl
        </button>
        {[
          { label: '↑', seq: '\x1b[A', title: 'Up arrow' },
          { label: '↓', seq: '\x1b[B', title: 'Down arrow' },
          { label: '←', seq: '\x1b[D', title: 'Left arrow' },
          { label: '→', seq: '\x1b[C', title: 'Right arrow' },
          { label: '|', seq: '|', title: 'Pipe' },
          { label: '/', seq: '/', title: 'Slash' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            title={k.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendVirtualKey(k.seq)}
            className="rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-200 active:bg-white/20 shrink-0"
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
  const bottomRef = useRef<HTMLDivElement | null>(null);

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
    if (active && !paused) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [filteredLines.length, active, paused]);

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
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px] border-b border-white/10 bg-[#121215]">
        <div className="flex items-center gap-2">
          <span className="font-mono text-zinc-100">
            {privacy.redactHostName(tab.serverId, tab.serverId)} / {tab.containerName}
          </span>
          <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-300">{source}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter logs..."
            className="w-36 sm:w-48 rounded-lg bg-white/8 px-2 py-0.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 border border-white/12 focus:outline-none focus:border-white/30"
          />
          <select
            value={tail}
            onChange={(e) => setTail(Number(e.target.value))}
            className="rounded-lg bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-100 border border-white/12"
          >
            <option value={100} className="bg-zinc-900">100 lines</option>
            <option value={200} className="bg-zinc-900">200 lines</option>
            <option value={500} className="bg-zinc-900">500 lines</option>
          </select>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-0.5 text-white/80 hover:bg-white/20 cursor-pointer"
          >
            {paused ? <Play className="w-3 h-3 text-emerald-300" /> : <Pause className="w-3 h-3" />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={() => setLines([])}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-0.5 text-white/80 hover:bg-white/20 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" /> Clear
          </button>
          <button
            type="button"
            onClick={downloadLogs}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-0.5 text-white/80 hover:bg-white/20 cursor-pointer"
          >
            <Download className="w-3 h-3" />
          </button>
          {dozzleUrl && (
            <a
              {...privacy.linkProps(dozzleUrl)}
              title={privacy.enabled ? privacy.redactUrl(dozzleUrl) : dozzleUrl}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-0.5 text-zinc-200 border border-white/15 hover:bg-white/15"
            >
              Dozzle <ExternalLink className="w-3 h-3" />
            </a>
          )}
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="inline-flex items-center justify-center rounded-lg bg-white/10 p-1 text-white/85 hover:bg-white/20 cursor-pointer"
              title={isFullscreen ? 'Exit fullscreen (⌘⇧F)' : 'Fullscreen logs (⌘⇧F)'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen logs'}
            >
              {isFullscreen ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed bg-[#0c0c0e]">
        {filteredLines.length === 0 ? (
          <div className="text-zinc-500">Waiting for log output...</div>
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
        <div ref={bottomRef} />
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

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const needsPin = activeTab?.kind === 'ssh' && pinRequired && !unlocked;
  const layoutKey = `${open}-${expanded}-${isFullscreen}-${fullPage}-${activeTab?.id}`;

  const heightClass = isFullscreen
    ? 'flex-1 min-h-0'
    : fullPage
      ? 'h-[calc(100dvh-188px-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-160px)] min-h-[240px]'
      : expanded
        ? 'h-[48vh] max-h-[48vh]'
        : 'h-[260px] max-h-[260px]';

  const bodyDynamicStyle: React.CSSProperties | undefined = useMemo(() => {
    if (isFullscreen || !fullPage || !viewportMetrics) return undefined;
    const isDesktop = viewportMetrics.width >= 1024;
    const chromeOffset = isDesktop
      ? 156
      : viewportMetrics.keyboardOpen
        ? 112
        : 188;
    return {
      height: `${Math.max(200, Math.round(viewportMetrics.height - chromeOffset))}px`,
    };
  }, [isFullscreen, fullPage, viewportMetrics]);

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
          ? 'fixed inset-0 z-[100] flex h-dvh w-screen flex-col overflow-hidden bg-[#0c0c0e]'
          : `liquid-glass pointer-events-auto flex flex-col overflow-hidden rounded-3xl shadow-2xl ${
              fullPage ? '' : 'max-h-[75vh]'
            }`
      }
    >
      {/* Tab Bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/10 bg-[#121215] shrink-0">
        <div className="flex flex-1 min-w-0 items-center gap-1.5 overflow-x-auto scrollbar-none">
          {tabs.map((tab) => {
            const isActive = (open || fullPage || isFullscreen) && activeTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                onClick={() => {
                  onSelectTab(tab.id);
                  if (!open && !fullPage) onToggleOpen();
                }}
                className={`group flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs cursor-pointer transition shrink-0 border ${
                  isActive
                    ? 'bg-white/12 border-white/25 text-zinc-100'
                    : 'bg-white/5 border-white/8 text-zinc-400 hover:bg-white/10 hover:text-zinc-100'
                }`}
              >
                {tab.kind === 'ssh' ? (
                  <Terminal className="w-3.5 h-3.5 text-zinc-200" />
                ) : (
                  <ScrollText className="w-3.5 h-3.5 text-zinc-400" />
                )}
                <span className="font-medium">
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
                  className="rounded-md p-0.5 text-zinc-500 hover:bg-white/15 hover:text-zinc-100"
                  aria-label="Close tab"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          {(fullPage || isFullscreen) && !readOnly && (
            <div className="flex items-center gap-1 pl-1 shrink-0">
              {servers
                .filter((s) => s.sshEnabled)
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onOpenTerminal(s)}
                    className="surface-chip rounded-xl px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer shrink-0"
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
                className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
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
                className="rounded-xl p-1.5 ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
                title={expanded ? 'Compact drawer' : 'Tall drawer'}
              >
                {expanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            )}
            {!isFullscreen && (
              <button
                type="button"
                onClick={onToggleOpen}
                className="rounded-xl p-1.5 ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
                title={open ? 'Minimize drawer' : 'Expand drawer'}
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
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 bg-[#0c0c0e] text-center">
              <Terminal className="w-9 h-9 text-zinc-400" />
              <div>
                <p className="text-sm font-semibold ink-1">
                  {readOnly
                    ? 'Interactive SSH Disabled (Read-Only Mode)'
                    : servers.some((s) => s.sshEnabled)
                      ? 'Open an Interactive SSH Session'
                      : 'No SSH Hosts Enabled'}
                </p>
                <p className="text-xs ink-2 mt-1">
                  {readOnly
                    ? 'SSH terminals are disabled by READ_ONLY=true. You can still stream live container logs from Apps or Servers & Disks.'
                    : servers.some((s) => s.sshEnabled)
                      ? `Connect directly to any of your ${servers.filter((s) => s.sshEnabled).length} configured SSH hosts, or stream container logs from Apps / Servers & Disks.`
                      : 'Enable ssh.enabled: true on a server in config.yaml to launch browser SSH sessions, or open container logs from Apps / Servers & Disks.'}
                </p>
              </div>
              {!readOnly && (
                <div className="flex flex-wrap justify-center gap-2 mt-2">
                  {servers
                    .filter((s) => s.sshEnabled)
                    .map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onOpenTerminal(s)}
                        className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium ink-1 cursor-pointer"
                      >
                        <Terminal className="w-3.5 h-3.5 ink-2" />
                        SSH {privacy.redactHostName(s.id, s.name)} ({privacy.redactIp(s.tailscaleIp)})
                      </button>
                    ))}
                </div>
              )}
            </div>
          ) : needsPin ? (
            <form
              onSubmit={verifyPin}
              className="flex flex-1 flex-col items-center justify-center gap-3 p-6 bg-[#0c0c0e]"
            >
              <div className="flex items-center gap-2 text-sm font-semibold ink-1">
                <Lock className="w-4 h-4 ink-2" />
                Enter Terminal PIN to connect via SSH
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="PIN"
                  autoFocus
                  className="rounded-xl bg-white/8 px-3 py-1.5 text-sm ink-1 border border-white/15 focus:outline-none focus:border-white/40"
                />
                <button
                  type="submit"
                  className="liquid-pill rounded-xl px-4 py-1.5 text-sm font-medium text-white cursor-pointer"
                >
                  Unlock
                </button>
              </div>
              {pinError && <p className="text-xs text-rose-300">{pinError}</p>}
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
      <div className="fixed inset-x-0 bottom-0 z-40 px-3 pb-3 pointer-events-none lg:static lg:z-auto lg:shrink-0 lg:px-6 lg:pb-3 lg:pt-1 lg:pointer-events-auto">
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
