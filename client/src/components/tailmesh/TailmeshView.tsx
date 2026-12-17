import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  FileCode2,
  Grid,
  KeyRound,
  Network,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Table2,
  Terminal,
  Waypoints,
} from 'lucide-react';
import type {
  SanitizedHomelabConfig,
  SanitizedServerConfig,
  TailmeshEdge,
  TailmeshPeer,
  TailmeshPingResult,
  TailmeshReachabilityCell,
  TailmeshSnapshot,
} from '../../../../shared/types';
import { DetailSideCard } from '../DetailSideCard';
import { usePrivacy } from '../../utils/privacy';
import {
  buildStaticDemoTailmeshSnapshot,
  simulateStaticDemoPing,
} from '../../utils/staticDemo';
import { TailmeshGraph } from './TailmeshGraph';
import { TailmeshMatrix } from './TailmeshMatrix';
import { TailmeshPeersTable } from './TailmeshPeersTable';
import { TailmeshPolicyDiagrams } from './TailmeshPolicyDiagrams';

export type TailmeshViewMode = 'graph' | 'policies' | 'matrix' | 'table';
type PeerFilter = 'all' | 'servers' | 'direct' | 'derp';

export interface TailmeshSelection {
  kind: 'peer' | 'cell' | 'edge';
  peer?: TailmeshPeer;
  cell?: {
    cell: TailmeshReachabilityCell;
    srcPeer: TailmeshPeer;
    dstPeer: TailmeshPeer;
  };
  edge?: TailmeshEdge;
}

interface TailmeshViewProps {
  config: SanitizedHomelabConfig;
  demoMode: boolean;
  staticMode: boolean;
  viewMode: TailmeshViewMode;
  refreshIntervalMs?: number;
  overviewTimestamp?: string;
  onChangeViewMode: (mode: TailmeshViewMode) => void;
  onViewHost?: (serverId: string) => void;
  onViewSecurityFindings?: (nodeId?: string) => void;
  onOpenTerminal?: (server: SanitizedServerConfig) => void;
  /** Server id to select once the snapshot is available (deep link from a host drawer). */
  focusNodeId?: string | null;
  onFocusConsumed?: () => void;
}

function formatTraffic(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const TailmeshView: React.FC<TailmeshViewProps> = ({
  config,
  demoMode,
  staticMode,
  viewMode,
  refreshIntervalMs = 15000,
  overviewTimestamp,
  onChangeViewMode,
  onViewHost,
  onViewSecurityFindings,
  onOpenTerminal,
  focusNodeId,
  onFocusConsumed,
}) => {
  const privacy = usePrivacy();
  const [snapshot, setSnapshot] = useState<TailmeshSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [peerFilter, setPeerFilter] = useState<PeerFilter>('all');
  const [showSubnetZones, setShowSubnetZones] = useState(true);
  const [showAclPorts, setShowAclPorts] = useState(true);
  const [showBlockedBoundaries, setShowBlockedBoundaries] = useState(true);
  const [pingingIps, setPingingIps] = useState<Set<string>>(new Set());
  const [pingingAll, setPingingAll] = useState(false);
  const [selection, setSelection] = useState<TailmeshSelection | null>(null);
  const clearSelection = useCallback(() => setSelection(null), []);
  const [pingResultsByIp, setPingResultsByIp] = useState<Record<string, TailmeshPingResult>>({});
  const lastOverviewTsRef = useRef<string | undefined>(overviewTimestamp);
  const lastSseAtRef = useRef<number>(0);

  const effectiveIntervalMs = Math.max(5000, refreshIntervalMs);

  useEffect(() => {
    if (!focusNodeId || !snapshot) return;
    const peer = snapshot.peers.find((p) => p.nodeId === focusNodeId);
    if (peer) {
      setPeerFilter('all');
      setSelection({ kind: 'peer', peer });
    }
    onFocusConsumed?.();
  }, [focusNodeId, snapshot, onFocusConsumed]);

  const applySnapshot = useCallback((data: TailmeshSnapshot) => {
    setSnapshot((prev) => {
      if (prev && prev.peers.length > 0 && data.peers.length === 0) {
        return { ...prev, warnings: data.warnings, collectedAt: data.collectedAt };
      }
      return data;
    });
    setSelection((cur) => {
      if (cur?.kind !== 'peer' || !cur.peer) return cur;
      const updated = data.peers.find((p) => p.id === cur.peer!.id);
      return updated ? { ...cur, peer: updated } : cur;
    });
    setError(null);
  }, []);

  const fetchSnapshot = useCallback(
    async (force = false, silent = false) => {
      if (staticMode) {
        const next = buildStaticDemoTailmeshSnapshot(config);
        applySnapshot(next);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (force) params.set('force', '1');
        if (demoMode) params.set('demo', '1');
        const qs = params.toString();
        const res = await fetch(`/api/tailmesh${qs ? `?${qs}` : ''}`);
        if (!res.ok) throw new Error(`Tailmesh error (${res.status})`);
        const data = (await res.json()) as TailmeshSnapshot;
        applySnapshot(data);
      } catch (err) {
        if (demoMode) {
          applySnapshot(buildStaticDemoTailmeshSnapshot(config));
        } else if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [applySnapshot, config, demoMode, staticMode],
  );

  useEffect(() => {
    void fetchSnapshot(false, false);
  }, [fetchSnapshot]);

  const hasPolicyLoaded = Boolean(snapshot?.policySummary.loaded);
  useEffect(() => {
    if (snapshot && !hasPolicyLoaded && viewMode === 'matrix') {
      onChangeViewMode('graph');
    }
  }, [snapshot, hasPolicyLoaded, viewMode, onChangeViewMode]);

  useEffect(() => {
    if (!autoRefresh) return;

    if (staticMode) {
      let timer: number | null = null;

      const schedule = () => {
        if (timer !== null) window.clearInterval(timer);
        if (document.visibilityState === 'hidden') return;
        timer = window.setInterval(() => {
          if (document.visibilityState !== 'hidden') {
            void fetchSnapshot(false, true);
          }
        }, effectiveIntervalMs);
      };

      const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') {
          if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
          }
        } else {
          void fetchSnapshot(false, true);
          schedule();
        }
      };

      schedule();
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        if (timer !== null) window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }

    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let fallbackTimer: number | null = null;
    let disposed = false;
    const qs = demoMode ? '?demo=1' : '';

    const disconnect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
    };

    const connect = () => {
      if (disposed || es || document.visibilityState === 'hidden') return;
      es = new EventSource(`/api/tailmesh/stream${qs}`);
      es.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as TailmeshSnapshot;
          lastSseAtRef.current = Date.now();
          applySnapshot(data);
          setLoading(false);
        } catch {
          // Ignore malformed event payload
        }
      };
      es.onerror = () => {
        disconnect();
        if (!disposed && document.visibilityState !== 'hidden') {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        disconnect();
      } else {
        void fetchSnapshot(true, true);
        connect();
      }
    };

    const onFocus = () => {
      if (document.visibilityState !== 'hidden') {
        void fetchSnapshot(true, true);
      }
    };

    connect();
    fallbackTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastSseAtRef.current >= effectiveIntervalMs) {
        void fetchSnapshot(true, true);
      }
    }, effectiveIntervalMs);

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      disconnect();
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [applySnapshot, autoRefresh, demoMode, effectiveIntervalMs, fetchSnapshot, staticMode]);

  useEffect(() => {
    if (!overviewTimestamp || overviewTimestamp === lastOverviewTsRef.current) return;
    lastOverviewTsRef.current = overviewTimestamp;
    if (autoRefresh) {
      void fetchSnapshot(false, true);
    }
  }, [overviewTimestamp, autoRefresh, fetchSnapshot]);

  const pingPeer = useCallback(
    async (peer: TailmeshPeer, refreshAfter = true) => {
      if (!peer.tailscaleIp) return;
      setPingingIps((prev) => new Set(prev).add(peer.tailscaleIp));
      try {
        let result: TailmeshPingResult;
        if (staticMode) {
          await new Promise((r) => setTimeout(r, 220));
          result = simulateStaticDemoPing({ targetIp: peer.tailscaleIp }, config);
        } else {
          const qs = demoMode ? '?demo=1' : '';
          const res = await fetch(`/api/tailmesh/ping${qs}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetIp: peer.tailscaleIp }),
          });
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(body.error || `Ping failed (${res.status})`);
          }
          result = (await res.json()) as TailmeshPingResult;
        }
        setPingResultsByIp((prev) => ({ ...prev, [result.targetIp]: result }));

        const resolveNextConn = (current: TailmeshPeer['connectionType']): TailmeshPeer['connectionType'] =>
          current === 'self'
            ? 'self'
            : result.connectionType === 'local'
              ? 'self'
              : result.connectionType === 'unreachable'
                ? current
                : result.connectionType;

        setSnapshot((cur) => {
          if (!cur) return cur;
          const pingedPeerIds = new Set<string>();
          const updatedPeers: TailmeshPeer[] = cur.peers.map((p): TailmeshPeer => {
            if (p.tailscaleIp !== result.targetIp) return p;
            pingedPeerIds.add(p.id);
            return {
              ...p,
              latencyMs: result.latencyMs ?? p.latencyMs,
              connectionType: resolveNextConn(p.connectionType),
              relay: result.relay ?? p.relay,
              curAddr: result.endpoint ?? p.curAddr,
            };
          });
          const updatedEdges = cur.edges.map((e) => {
            if (!pingedPeerIds.has(e.targetPeerId) && !pingedPeerIds.has(e.sourcePeerId)) return e;
            if (e.kind !== 'transport' && e.kind !== 'policy') return e;
            const targetPeer = updatedPeers.find((p) => p.id === e.targetPeerId);
            const nextEdgeConn =
              targetPeer && targetPeer.connectionType !== 'self'
                ? targetPeer.connectionType
                : resolveNextConn(e.connectionType || 'direct');
            const nextLatency = result.latencyMs ?? e.latencyMs;
            const nextRelay = result.relay ?? e.relay;
            return {
              ...e,
              connectionType: nextEdgeConn,
              relay: nextRelay,
              latencyMs: nextLatency,
              label:
                e.kind === 'transport'
                  ? nextEdgeConn === 'derp'
                    ? `DERP${nextRelay ? `:${nextRelay}` : ''}${nextLatency ? ` · ${nextLatency}ms` : ''}`
                    : `Direct${nextLatency ? ` · ${nextLatency}ms` : ''}`
                  : e.label,
            };
          });
          return { ...cur, peers: updatedPeers, edges: updatedEdges };
        });

        setSelection((cur) => {
          if (cur?.kind !== 'peer' || !cur.peer || cur.peer.tailscaleIp !== result.targetIp) {
            return cur;
          }
          return {
            ...cur,
            peer: {
              ...cur.peer,
              latencyMs: result.latencyMs ?? cur.peer.latencyMs,
              connectionType: resolveNextConn(cur.peer.connectionType),
              relay: result.relay ?? cur.peer.relay,
              curAddr: result.endpoint ?? cur.peer.curAddr,
            },
          };
        });

        if (refreshAfter && !staticMode && !demoMode) {
          void fetchSnapshot(true, true);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setPingingIps((prev) => {
          const next = new Set(prev);
          next.delete(peer.tailscaleIp);
          return next;
        });
      }
    },
    [config, demoMode, fetchSnapshot, staticMode],
  );

  const pingAllPeers = async () => {
    if (!snapshot || pingingAll) return;
    setPingingAll(true);
    try {
      const targets = snapshot.peers.filter(
        (p) => p.online && p.connectionType !== 'self' && p.tailscaleIp,
      );
      if (staticMode) {
        await Promise.allSettled(targets.map((p) => pingPeer(p, false)));
        return;
      }

      const qs = demoMode ? '?demo=1' : '';
      const res = await fetch(`/api/tailmesh/ping-all${qs}`, { method: 'POST' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Ping-all failed (${res.status})`);
      }
      const data = (await res.json()) as {
        results: TailmeshPingResult[];
        snapshot: TailmeshSnapshot;
      };
      if (Array.isArray(data.results)) {
        setPingResultsByIp((prev) => {
          const next = { ...prev };
          for (const r of data.results) {
            if (r.targetIp) next[r.targetIp] = r;
          }
          return next;
        });
      }
      if (data.snapshot && data.snapshot.peers.length > 0) {
        applySnapshot(data.snapshot);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPingingAll(false);
    }
  };

  const filteredPeers = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.peers.filter((p) => {
      if (peerFilter === 'servers') return Boolean(p.nodeId || p.tags.length > 0);
      if (peerFilter === 'direct') return p.connectionType === 'direct' || p.connectionType === 'self';
      if (peerFilter === 'derp') return p.connectionType === 'derp';
      return true;
    });
  }, [snapshot, peerFilter]);
  // Policies and the policy matrix are drawn from the whole tailnet policy, not the peer list.
  const peerFilterApplies =
    viewMode === 'graph' || viewMode === 'table' || (viewMode === 'matrix' && !hasPolicyLoaded);

  const summary = useMemo(() => {
    const peers = snapshot?.peers || [];
    const online = peers.filter((p) => p.online).length;
    const direct = peers.filter((p) => p.connectionType === 'direct').length;
    const derp = peers.filter((p) => p.connectionType === 'derp').length;
    const tagged = peers.filter((p) => p.tags.length > 0).length;
    const subnetRouters = peers.filter(
      (p) => p.approvedRoutes.length > 0 || p.advertisedRoutes.length > 0,
    ).length;
    const iso = snapshot?.isolationChecks || [];
    const isoPass = iso.filter((i) => i.status === 'pass').length;
    return {
      total: peers.length,
      online,
      direct,
      derp,
      tagged,
      subnetRouters,
      isoTotal: iso.length,
      isoPass,
    };
  }, [snapshot]);

  const peerById = useMemo(
    () => new Map((snapshot?.peers || []).map((p) => [p.id, p])),
    [snapshot?.peers],
  );

  const selectedPeerRules = useMemo(() => {
    if (selection?.kind !== 'peer' || !selection.peer || !snapshot) return { outbound: [], inbound: [] };
    const pid = selection.peer.id;
    const idx = snapshot.reachabilityMatrix.peerIds.indexOf(pid);
    if (idx === -1) return { outbound: [], inbound: [] };

    const outbound: Array<{ targetName: string; access: string; ports: string[] }> = [];
    const inbound: Array<{ sourceName: string; access: string; ports: string[] }> = [];

    snapshot.reachabilityMatrix.peerIds.forEach((otherId, otherIdx) => {
      if (otherId === pid) return;
      const otherPeer = peerById.get(otherId);
      const otherName = otherPeer
        ? privacy.redactHostName(otherPeer.nodeId || otherPeer.id, otherPeer.hostName)
        : otherId;

      const outCell = snapshot.reachabilityMatrix.cells[idx]?.[otherIdx];
      if (outCell && (outCell.access === 'full' || outCell.access === 'scoped')) {
        outbound.push({ targetName: otherName, access: outCell.access, ports: outCell.ports });
      }
      const inCell = snapshot.reachabilityMatrix.cells[otherIdx]?.[idx];
      if (inCell && (inCell.access === 'full' || inCell.access === 'scoped')) {
        inbound.push({ sourceName: otherName, access: inCell.access, ports: inCell.ports });
      }
    });

    return { outbound, inbound };
  }, [selection, snapshot, peerById, privacy]);

  const activePeer = selection?.kind === 'peer' ? selection.peer : undefined;
  const activePeerServer = activePeer?.nodeId
    ? config.servers.find((s) => s.id === activePeer.nodeId)
    : undefined;
  const activePeerPing = activePeer?.tailscaleIp ? pingResultsByIp[activePeer.tailscaleIp] : undefined;

  const sideCardMeta = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === 'peer' && selection.peer) {
      const p = selection.peer;
      return {
        title: privacy.redactHostName(p.nodeId || p.id, p.hostName),
        subtitle: `${privacy.redactIp(p.tailscaleIp)} · ${p.os}${p.role ? ` · ${p.role}` : ''}`,
      };
    }
    if (selection.kind === 'cell' && selection.cell) {
      const { cell, srcPeer, dstPeer } = selection.cell;
      const srcName = privacy.redactHostName(srcPeer.nodeId || srcPeer.id, srcPeer.hostName);
      const dstName = privacy.redactHostName(dstPeer.nodeId || dstPeer.id, dstPeer.hostName);
      return {
        title: `${srcName} → ${dstName}`,
        subtitle: `Reachability: ${cell.access.toUpperCase()}`,
      };
    }
    if (selection.kind === 'edge' && selection.edge) {
      const e = selection.edge;
      const src = peerById.get(e.sourcePeerId);
      const dst = peerById.get(e.targetPeerId);
      const srcName = src ? privacy.redactHostName(src.nodeId || src.id, src.hostName) : e.sourcePeerId;
      const dstName = dst ? privacy.redactHostName(dst.nodeId || dst.id, dst.hostName) : privacy.redactText(e.targetPeerId);
      return {
        title: privacy.redactText(e.label),
        subtitle: `${srcName} → ${dstName} · ${e.kind}`,
      };
    }
    return null;
  }, [selection, peerById, privacy]);

  return (
    <div className="space-y-3">
      {/* Streamlined Command Bar & Inline Toolbar */}
      <section className="liquid-glass rounded-3xl px-4 py-3 sm:px-5 sm:py-3.5 space-y-2.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2
              title="Interactive WireGuard mesh peers, Direct vs. DERP transport, subnet router zones, and zero-trust isolation assertions."
              className="text-sm sm:text-base font-semibold tracking-tight ink-1"
            >
              Tailmesh
            </h2>
            {snapshot?.tailnetName && (
              <span className="surface-chip rounded-full px-2.5 py-0.5 font-mono text-[11px] ink-2">
                {privacy.redactText(snapshot.tailnetName)}
              </span>
            )}
            {snapshot && (
              <span className="font-mono text-[11px] ink-3">
                · {snapshot.source}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full lg:w-auto">
            {/* View Mode Segmented Control */}
            <div
              role="group"
              aria-label="Tailmesh view mode"
              className="surface-chip flex flex-1 sm:flex-initial items-center gap-0.5 rounded-2xl p-1"
            >
              {[
                { id: 'graph' as const, label: 'Graph', fullTitle: 'Mesh Graph', icon: Network },
                ...(hasPolicyLoaded || (snapshot?.isolationChecks.length ?? 0) > 0
                  ? [{ id: 'policies' as const, label: 'Policies', fullTitle: 'Policy & ACL Diagrams', icon: FileCode2 }]
                  : []),
                ...(hasPolicyLoaded
                  ? [{ id: 'matrix' as const, label: 'Matrix', fullTitle: 'Reachability Matrix', icon: Grid }]
                  : []),
                { id: 'table' as const, label: 'Table', fullTitle: 'Peers Table', icon: Table2 },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = viewMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    title={tab.fullTitle}
                    onClick={() => onChangeViewMode(tab.id)}
                    className={`inline-flex flex-1 sm:flex-initial justify-center items-center gap-1 sm:gap-1.5 rounded-xl px-2 sm:px-2.5 py-1.5 min-h-[32px] text-[11px] sm:text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                      active ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => void pingAllPeers()}
              disabled={pingingAll || !snapshot}
              title="Ping all online peers"
              className="liquid-pill inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {pingingAll ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-emerald-400" />
              )}
              {pingingAll ? 'Pinging...' : 'Ping All'}
            </button>

            <button
              type="button"
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh((v) => !v)}
              title={
                autoRefresh
                  ? `Auto-refreshing every ${Math.round(effectiveIntervalMs / 1000)}s (click to pause)`
                  : 'Auto-refresh paused (click to resume)'
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[11px] font-mono cursor-pointer transition ${
                autoRefresh ? 'pill-ok' : 'surface-chip ink-3 hover:ink-1'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-current opacity-40'
                }`}
              />
              {autoRefresh ? `Auto · ${Math.round(effectiveIntervalMs / 1000)}s` : 'Paused'}
            </button>

            <button
              type="button"
              onClick={() => void fetchSnapshot(true, false)}
              disabled={loading}
              title="Refresh Tailmesh snapshot now"
              className="surface-chip rounded-full p-1.5 ink-2 hover:ink-1 cursor-pointer"
              aria-label="Refresh Tailmesh snapshot"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Single Inline Summary + Peer Filters + Graph Overlays Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-2.5 border-t border-[var(--surface-border)]">
          {/* Inline 5-Metric Summary Readout */}
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px]">
            <span
              title={`Peers online (${summary.online} of ${summary.total}, including self)`}
              className="inline-flex items-center gap-1.5 ink-3"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>Online</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">
                {summary.online}/{summary.total}
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 ink-3">
              <span>Direct / DERP</span>
              <span className="font-mono font-semibold tabular-nums">
                <span className="text-emerald-300">{summary.direct}</span>
                <span className="ink-3 mx-0.5">/</span>
                <span className={summary.derp > 0 ? 'text-amber-300' : 'ink-2'}>{summary.derp}</span>
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 ink-3">
              <Shield className="w-3 h-3 text-indigo-300" />
              <span>Tagged</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">{summary.tagged}</span>
            </span>

            <span className="inline-flex items-center gap-1.5 ink-3">
              <Waypoints className="w-3 h-3 text-amber-300" />
              <span>Routers</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">{summary.subnetRouters}</span>
            </span>

            <span className="inline-flex items-center gap-1.5 ink-3">
              <ShieldCheck
                className={`w-3 h-3 ${
                  summary.isoTotal === 0
                    ? 'ink-3'
                    : summary.isoPass === summary.isoTotal
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                }`}
              />
              <span>Isolation</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">
                {summary.isoTotal > 0 ? `${summary.isoPass}/${summary.isoTotal}` : '0'}
              </span>
            </span>
          </div>

          {/* Peer Filters & Graph Overlay Toggles */}
          <div className="flex flex-wrap items-center gap-2">
            {peerFilterApplies && (
              <div
                role="group"
                aria-label="Filter Tailmesh peers"
                className="surface-chip inline-flex max-w-full items-center gap-0.5 rounded-full p-0.5 overflow-x-auto scrollbar-none"
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'servers', label: 'Servers' },
                    { id: 'direct', label: 'Direct' },
                    { id: 'derp', label: 'DERP' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={peerFilter === f.id}
                    onClick={() => setPeerFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 min-h-[28px] text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                      peerFilter === f.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            {viewMode === 'graph' && (
              <div
                role="group"
                aria-label="Graph overlays"
                className="flex flex-wrap items-center gap-1.5 text-[11px]"
              >
                <button
                  type="button"
                  aria-pressed={showSubnetZones}
                  title="Toggle LAN Subnet Zones"
                  onClick={() => setShowSubnetZones((v) => !v)}
                  className={`rounded-full border px-2.5 py-1 min-h-[28px] font-medium cursor-pointer transition ${
                    showSubnetZones ? 'badge-peach' : 'surface-chip ink-3 hover:ink-1'
                  }`}
                >
                  Zones
                </button>
                <button
                  type="button"
                  aria-pressed={showAclPorts}
                  title="Toggle ACL Port Labels"
                  onClick={() => setShowAclPorts((v) => !v)}
                  className={`rounded-full border px-2.5 py-1 min-h-[28px] font-medium cursor-pointer transition ${
                    showAclPorts ? 'badge-sky' : 'surface-chip ink-3 hover:ink-1'
                  }`}
                >
                  ACL Ports
                </button>
                <button
                  type="button"
                  aria-pressed={showBlockedBoundaries}
                  title="Toggle Blocked Zero-Trust Boundaries"
                  onClick={() => setShowBlockedBoundaries((v) => !v)}
                  className={`rounded-full border px-2.5 py-1 min-h-[28px] font-medium cursor-pointer transition ${
                    showBlockedBoundaries ? 'pill-err' : 'surface-chip ink-3 hover:ink-1'
                  }`}
                >
                  Blocked
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Policy / Collection Warnings */}
        {(error || (snapshot && (snapshot.warnings.length > 0 || snapshot.policySummary.warnings.length > 0))) && (
          <div className="space-y-1.5">
            {error && (
              <div className="pill-err rounded-xl border px-3 py-2 text-xs">{privacy.redactText(error)}</div>
            )}
            {snapshot?.policySummary.warnings.map((w) => (
              <div
                key={w.id}
                className="pill-warn flex items-start gap-2 rounded-xl border px-3 py-2 text-xs"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">{privacy.redactText(w.title)}</span>
                  <span className="ml-1.5 opacity-90">{privacy.redactText(w.detail)}</span>
                </div>
              </div>
            ))}
            {snapshot?.warnings.map((w, i) => (
              <div key={i} className="surface-chip rounded-xl px-3 py-1.5 text-[11px] ink-2">
                {privacy.redactText(w)}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Active Workspace View */}
      {!snapshot ? (
        <div className="liquid-glass rounded-3xl p-10 text-center text-xs ink-3">
          {loading ? 'Collecting Tailmesh topology...' : 'No Tailmesh snapshot available.'}
        </div>
      ) : peerFilterApplies && snapshot.peers.length > 0 && filteredPeers.length === 0 ? (
        <div className="liquid-glass rounded-3xl p-8 text-center space-y-3">
          <p className="text-xs ink-2">
            No peers match the <span className="font-mono font-semibold ink-1">{peerFilter}</span> filter right now (peers may have transitioned after probing).
          </p>
          <button
            type="button"
            onClick={() => setPeerFilter('all')}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
          >
            Show All Peers ({snapshot.peers.length})
          </button>
        </div>
      ) : viewMode === 'graph' ? (
        <TailmeshGraph
          snapshot={snapshot}
          peers={filteredPeers}
          showSubnetZones={showSubnetZones}
          showAclPorts={showAclPorts}
          showBlockedBoundaries={showBlockedBoundaries}
          selectedPeerId={selection?.peer?.id ?? null}
          selectedEdgeId={selection?.edge?.id ?? null}
          onSelectPeer={(peer) => setSelection({ kind: 'peer', peer })}
          onSelectEdge={(edge) => setSelection({ kind: 'edge', edge })}
          onClearSelection={clearSelection}
        />
      ) : viewMode === 'policies' ? (
        <TailmeshPolicyDiagrams snapshot={snapshot} />
      ) : viewMode === 'matrix' && hasPolicyLoaded ? (
        <TailmeshMatrix
          snapshot={snapshot}
          selectedCellKey={
            selection?.cell ? `${selection.cell.srcPeer.id}->${selection.cell.dstPeer.id}` : null
          }
          onSelectCell={(cell, srcPeer, dstPeer) =>
            setSelection({ kind: 'cell', cell: { cell, srcPeer, dstPeer } })
          }
        />
      ) : (
        <TailmeshPeersTable
          peers={filteredPeers}
          pingingIps={pingingIps}
          selectedPeerId={selection?.peer?.id ?? null}
          onSelectPeer={(peer) => setSelection({ kind: 'peer', peer })}
          onPingPeer={(peer) => void pingPeer(peer)}
        />
      )}

      {/* Slide-over Detail Card from Right Side */}
      <DetailSideCard
        inspector
        open={Boolean(selection && sideCardMeta)}
        title={sideCardMeta?.title || 'Mesh Details'}
        subtitle={sideCardMeta?.subtitle}
        onClose={() => setSelection(null)}
        footer={
          activePeer ? (
            <>
              {activePeer.tailscaleIp && (
                <button
                  type="button"
                  disabled={pingingIps.has(activePeer.tailscaleIp)}
                  onClick={() => void pingPeer(activePeer)}
                  className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {pingingIps.has(activePeer.tailscaleIp) ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  Ping Peer
                </button>
              )}
              {activePeer.nodeId && onViewHost && (
                <button
                  type="button"
                  onClick={() => {
                    setSelection(null);
                    onViewHost(activePeer.nodeId!);
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <Server className="w-3.5 h-3.5" /> View Host
                </button>
              )}
              {onViewSecurityFindings && (
                <button
                  type="button"
                  onClick={() => {
                    const nodeId = activePeer.nodeId;
                    setSelection(null);
                    onViewSecurityFindings(nodeId);
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> Security Findings
                </button>
              )}
              {activePeerServer?.sshEnabled && !config.readOnly && onOpenTerminal && (
                <button
                  type="button"
                  onClick={() => {
                    setSelection(null);
                    onOpenTerminal(activePeerServer);
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> Open SSH
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {selection?.kind === 'peer' && activePeer && (
          <div className="space-y-4">
            {/* Identity & WireGuard Transport */}
            <section className="liquid-glass-subtle rounded-2xl p-3.5 space-y-2 text-xs font-mono">
              <div className="text-[10.5px] font-sans font-semibold uppercase tracking-wider ink-3 mb-1">
                Identity & WireGuard Transport
              </div>
              <div className="flex justify-between gap-2">
                <span className="ink-3">Status</span>
                <span className={activePeer.online ? 'text-emerald-300 font-semibold' : 'ink-3'}>
                  {activePeer.online ? 'Online' : 'Offline'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="ink-3">MagicDNS</span>
                <span className="truncate ink-1">{privacy.redactText(activePeer.dnsName)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="ink-3">Transport</span>
                <span className="ink-1">
                  {activePeer.connectionType === 'derp'
                    ? `DERP:${privacy.redactRelay(activePeer.relay || 'rel')}`
                    : activePeer.connectionType}
                  {activePeer.latencyMs !== undefined ? ` · ${activePeer.latencyMs}ms` : ''}
                </span>
              </div>
              {activePeer.curAddr && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Endpoint</span>
                  <span className="truncate ink-1">{privacy.redactText(activePeer.curAddr)}</span>
                </div>
              )}
              {activePeer.userLogin && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">User</span>
                  <span className="truncate ink-1">{privacy.redactText(activePeer.userLogin)}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="ink-3">Key Expiry</span>
                <span className="inline-flex items-center gap-1 ink-1">
                  <KeyRound className="w-3 h-3 shrink-0" />
                  {activePeer.expiryDisabled
                    ? 'Expiry disabled'
                    : activePeer.keyExpiry
                      ? activePeer.keyExpiry.slice(0, 10)
                      : 'Active'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="ink-3">Traffic RX / TX</span>
                <span className="ink-1">
                  {formatTraffic(activePeer.rxBytes)} / {formatTraffic(activePeer.txBytes)}
                </span>
              </div>
            </section>

            {/* Tags & Subnet Routes */}
            {(activePeer.tags.length > 0 || activePeer.advertisedRoutes.length > 0 || activePeer.exposedPorts?.length) && (
              <section className="space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                  Tags, Routes & Services
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activePeer.tags.map((t) => (
                    <span key={t} className="badge-lavender rounded-lg border px-2 py-0.5 font-mono text-[11px]">
                      {t}
                    </span>
                  ))}
                  {activePeer.advertisedRoutes.map((cidr) => (
                    <span
                      key={cidr}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] ${
                        activePeer.approvedRoutes.includes(cidr) ? 'badge-peach' : 'pill-warn'
                      }`}
                    >
                      <Waypoints className="w-3 h-3" />
                      {privacy.redactText(cidr)}
                      {activePeer.approvedRoutes.includes(cidr) ? '' : ' (unapproved)'}
                    </span>
                  ))}
                  {activePeer.exposedPorts?.map((ep) => (
                    <span key={ep} className="surface-chip rounded-lg px-2 py-0.5 font-mono text-[11px] ink-2">
                      {privacy.redactText(ep)}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* Live Ping Result */}
            {activePeerPing && (
              <section className="surface-chip rounded-2xl p-3 space-y-1.5 text-xs">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                  Latest Peer Ping Probe
                </div>
                <div className="font-mono text-xs ink-1">
                  {activePeerPing.reachable
                    ? `${activePeerPing.connectionType.toUpperCase()} · ${activePeerPing.latencyMs}ms${activePeerPing.relay ? ` (DERP:${privacy.redactRelay(activePeerPing.relay)})` : ''}`
                    : `Unreachable: ${privacy.redactText(activePeerPing.error || 'timeout')}`}
                </div>
                {activePeerPing.samples.length > 0 && (
                  <div className="space-y-0.5 font-mono text-[10.5px] ink-3">
                    {activePeerPing.samples.map((s, i) => (
                      <div key={i}>
                        sample #{i + 1}: {s.latencyMs}ms via {privacy.redactText(s.via)}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Policy ACL / Grant Reachability */}
            {(selectedPeerRules.outbound.length > 0 || selectedPeerRules.inbound.length > 0) && (
              <section className="space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                  Policy Reachability
                </div>
                {selectedPeerRules.outbound.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] ink-3">Outbound Allowed</div>
                    {selectedPeerRules.outbound.map((r) => (
                      <div key={`out-${r.targetName}`} className="surface-chip flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs">
                        <span className="font-medium ink-1">→ {r.targetName}</span>
                        <span className="font-mono text-[11px] ink-2">
                          {r.ports.includes('*') ? '*:*' : r.ports.map((p) => `:${p}`).join(', ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {selectedPeerRules.inbound.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <div className="text-[11px] ink-3">Inbound Allowed</div>
                    {selectedPeerRules.inbound.map((r) => (
                      <div key={`in-${r.sourceName}`} className="surface-chip flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs">
                        <span className="font-medium ink-1">{r.sourceName} →</span>
                        <span className="font-mono text-[11px] ink-2">
                          {r.ports.includes('*') ? '*:*' : r.ports.map((p) => `:${p}`).join(', ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {selection?.kind === 'cell' && selection.cell && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5">
              <span className="surface-chip rounded-full px-2.5 py-0.5 font-mono text-[11px] uppercase ink-1">
                Access: {selection.cell.cell.access}
                {selection.cell.cell.conditional ? ' (conditional)' : ''}
              </span>
              {selection.cell.cell.ports.map((p) => (
                <span key={p} className="badge-sky rounded-full border px-2.5 py-0.5 font-mono text-[11px]">
                  :{p}
                </span>
              ))}
            </div>

            {selection.cell.cell.matchingRules.length > 0 ? (
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Matching ACL / Grant Rules
                </div>
                {selection.cell.cell.matchingRules.map((r) => (
                  <div key={r.index} className="surface-chip rounded-xl p-3 font-mono text-xs ink-1 space-y-1">
                    <div className="text-[11px] uppercase ink-3">{r.ruleType} · accept</div>
                    <div className="break-words">
                      {privacy.redactText(r.src.join(', '))} → {privacy.redactText(r.dst.join(', '))}
                    </div>
                    {r.srcPosture && r.srcPosture.length > 0 && (
                      <div className="text-[11px] ink-3">srcPosture: {r.srcPosture.join(', ')}</div>
                    )}
                  </div>
                ))}
                {selection.cell.cell.conditions && selection.cell.cell.conditions.length > 0 && (
                  <div className="pill-warn rounded-xl border p-3 text-xs space-y-1">
                    <div className="font-semibold">
                      {selection.cell.cell.conditional
                        ? 'Access depends on conditions the policy file cannot confirm'
                        : 'Some matching rules depend on runtime conditions'}
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {selection.cell.cell.conditions.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            ) : (
              <div className="surface-chip rounded-xl p-3 text-xs ink-3">
                {selection.cell.cell.access === 'denied'
                  ? 'No ACL or grant rule permits traffic along this path (default deny).'
                  : 'No ACL policy loaded; configure tailscale.policySource to evaluate exact rule paths.'}
              </div>
            )}

            {selection.cell.cell.isolationChecks.length > 0 && (
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Latest Isolation Probe Results
                </div>
                {selection.cell.cell.isolationChecks.map((iso) => (
                  <div
                    key={iso.id}
                    className={`rounded-xl border p-3 text-xs space-y-1 ${
                      iso.status === 'pass'
                        ? 'pill-ok'
                        : iso.status === 'fail'
                          ? 'pill-err'
                          : 'surface-chip ink-2'
                    }`}
                  >
                    <div className="font-semibold flex items-center justify-between gap-2">
                      <span>{privacy.redactText(iso.name)}</span>
                      <span className="font-mono text-[11px] uppercase">{iso.status}</span>
                    </div>
                    {iso.detail && (
                      <div className="font-mono text-[11px] opacity-90">
                        {privacy.redactText(iso.detail)}
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}
          </div>
        )}

        {selection?.kind === 'edge' && selection.edge && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5 font-mono text-xs">
              <span className="surface-chip rounded-full px-2.5 py-0.5 ink-1">
                {selection.edge.kind}
              </span>
              {selection.edge.ruleType && (
                <span className="badge-sky rounded-full border px-2.5 py-0.5">
                  {selection.edge.ruleType}
                </span>
              )}
              {selection.edge.isolationStatus && (
                <span
                  className={`rounded-full border px-2.5 py-0.5 ${
                    selection.edge.isolationStatus === 'pass' ? 'pill-ok' : 'pill-err'
                  }`}
                >
                  probe: {selection.edge.isolationStatus}
                </span>
              )}
            </div>
            {selection.edge.description && (
              <p className="text-xs ink-2 leading-relaxed">
                {privacy.redactText(selection.edge.description)}
              </p>
            )}
            {selection.edge.ports.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Ports
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selection.edge.ports.map((p) => (
                    <span key={p} className="surface-chip rounded-lg px-2 py-0.5 font-mono text-xs ink-1">
                      :{p}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {selection.edge.kind === 'isolation-blocked' && (
              <div className="pill-err flex items-center gap-2 rounded-xl border p-3 text-xs">
                <ShieldOff className="w-4 h-4 shrink-0" />
                <span>Zero-trust boundary verified: traffic on this path is expected to be blocked.</span>
              </div>
            )}
            {activePeerServer?.externalLinks?.consoleUrl && (
              <a
                {...privacy.linkProps(activePeerServer.externalLinks.consoleUrl)}
                className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs ink-1"
              >
                Open Host Console <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}
      </DetailSideCard>
    </div>
  );
};
