import React, { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import { Eraser, Expand, Minus, Plus, RotateCw, ShieldAlert, Shrink } from 'lucide-react';
import { usePrivacy } from '../utils/privacy';
import { STATIC_DEMO_CONFIG } from '../utils/staticDemo';
import { buildWsUrl } from '../utils/wsUrl';
import type { DrawerTab } from './WorkspaceDrawer';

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
      const demoServer = STATIC_DEMO_CONFIG.servers.find((s) => s.id === tab.serverId);
      const rawHostLabel = demoServer?.name || demoServer?.hostname || tab.serverName || tab.serverId;
      const hostLabel = privacyRef.current.enabled
        ? privacyRef.current.redactHostName(tab.serverId, rawHostLabel)
        : rawHostLabel;
      const hostIp =
        demoServer?.tailscaleIp ||
        demoServer?.lanIp ||
        tab.sshTarget?.split('@')[1]?.split(':')[0] ||
        '100.64.0.10';
      const promptUser = demoServer?.sshUsername || 'ops';
      const arch = demoServer?.arch || 'x86_64';
      const isTermux = demoServer?.metricsMode === 'ssh-termux';
      const promptStr = `\x1b[38;5;114m${promptUser}@${hostLabel}\x1b[0m:\x1b[38;5;75m~\x1b[0m$ `;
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
          writeLine(promptUser);
          return;
        }
        if (cmd === 'uname -a') {
          writeLine(
            isTermux
              ? `Linux ${hostLabel} 5.15.104-android13-8 #1 SMP PREEMPT ${arch} Android`
              : `Linux ${hostLabel} 6.8.0-49-generic #49-Ubuntu SMP PREEMPT_DYNAMIC ${arch} GNU/Linux`,
          );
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
          STATIC_DEMO_CONFIG.servers.forEach((srv, idx) => {
            const peerOs =
              srv.metricsMode === 'ssh-termux' || srv.platform === 'edge-android'
                ? 'termux'
                : 'linux';
            const tagCol = idx === 0 ? 'ops@    ' : 'tagged  ';
            const statusCol =
              srv.id === tab.serverId
                ? '-'
                : idx === 2
                  ? 'active; relay "nyc", tx 44210 rx 89120'
                  : 'active; direct 203.0.113.20:41641, tx 1420980 rx 984210';
            writeLine(
              `${srv.tailscaleIp.padEnd(12)} ${srv.name.padEnd(14)} ${tagCol} ${peerOs.padEnd(7)} ${statusCol}`,
            );
          });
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
        writeLine(`\x1b[38;5;245m[demo] Connected to simulated PTY on ${hostLabel} (${hostIp})\x1b[0m`);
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
  }, [tab.serverId, tab.serverName, tab.sshTarget, pin, sessionNonce, staticMode]);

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

export default SshTerminalPane;
