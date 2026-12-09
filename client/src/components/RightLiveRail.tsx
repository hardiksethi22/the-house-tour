import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Box,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Network,
  PanelRightClose,
  ScrollText,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  AppHealthStatus,
  ContainerInfo,
  HostTelemetry,
  IntegrationsConfig,
  SanitizedServerConfig,
  ServiceHealthState,
  TailscaleLivePeer,
  TailscalePeerConfig,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { formatImageUpdateLabel, formatMemoryMb } from '../utils/format';
import { usePrivacy } from '../utils/privacy';

interface RightLiveRailProps {
  open: boolean;
  mobileOpen: boolean;
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  apps: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  containers: ContainerInfo[];
  integrations: IntegrationsConfig;
  tailscaleLivePeers: TailscaleLivePeer[];
  tailscaleConfigPeers?: TailscalePeerConfig[];
  onOpenTailmesh?: () => void;
  onCloseMobile: () => void;
  onToggleOpen: () => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onInspectUpdates: () => void;
  onNavigateNodes: (serverId?: string) => void;
  onNavigateApps: () => void;
}

function hostPortLabel(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return urlStr.replace(/^https?:\/\//, '');
  }
}

export const RightLiveRail: React.FC<RightLiveRailProps> = ({
  open,
  mobileOpen,
  servers,
  hosts,
  apps,
  appHealth,
  containers,
  integrations,
  tailscaleLivePeers,
  tailscaleConfigPeers = [],
  onOpenTailmesh,
  onCloseMobile,
  onToggleOpen,
  onOpenLogs,
  onInspectUpdates,
  onNavigateNodes,
  onNavigateApps,
}) => {
  const privacy = usePrivacy();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1400);
    } catch {
      // ignore
    }
  };

  const consoleNodes = useMemo(
    () =>
      servers
        .map((s) => {
          const url = s.externalLinks?.consoleUrl || s.externalLinks?.casaosUrl;
          if (!url) return null;
          return {
            server: s,
            url,
            label: s.externalLinks?.consoleLabel || (s.externalLinks?.casaosUrl ? 'CasaOS' : 'Console'),
            icon: s.externalLinks?.consoleIcon || 'layout-grid',
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
    [servers],
  );

  const integrationLinks = useMemo(() => {
    const entries: Array<{ id: string; label: string; url: string; healthState?: ServiceHealthState; reason?: string }> = [];
    const candidates: Array<{ id: string; label: string; url?: string }> = [
      { id: 'beszel', label: 'Beszel', url: integrations.beszelUrl },
      { id: 'dozzle', label: 'Dozzle', url: integrations.dozzleUrl },
      { id: 'uptime-kuma', label: 'Uptime Kuma', url: integrations.uptimeKumaUrl },
      { id: 'portainer', label: 'Portainer', url: integrations.portainerUrl },
      { id: 'wud', label: 'WUD', url: integrations.wudUrl },
      { id: 'ntfy', label: 'ntfy', url: integrations.ntfyUrl },
    ];
    for (const c of candidates) {
      if (!c.url) continue;
      const matchingApp = apps.find((a) => a.id === c.id || a.url === c.url);
      const h = matchingApp ? appHealth[matchingApp.id] : undefined;
      const healthState: ServiceHealthState | undefined = h?.state
        ? h.state
        : h?.reachable === true
          ? 'healthy'
          : h?.reachable === false
            ? 'unreachable'
            : undefined;
      entries.push({ id: c.id, label: c.label, url: c.url, healthState, reason: h?.reason });
    }
    return entries;
  }, [integrations, apps, appHealth]);

  const topContainers = useMemo(() => {
    return containers
      .filter((c) => c.state === 'running')
      .slice()
      .sort((a, b) => {
        const cpuDiff = (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1);
        if (Math.abs(cpuDiff) > 0.25) return cpuDiff;
        return (b.memoryUsedMb ?? 0) - (a.memoryUsedMb ?? 0);
      })
      .slice(0, 5);
  }, [containers]);

  const upgradeableContainers = useMemo(
    () => containers.filter((c) => c.imageUpdate?.status === 'update-available'),
    [containers],
  );

  const diskAlerts = useMemo(() => {
    const alerts: Array<{ serverId: string; serverName: string; mount: string; detail: string; severity: 'warn' | 'err' }> = [];
    for (const srv of servers) {
      const disks = hosts[srv.id]?.disks || [];
      for (const d of disks) {
        if (d.health !== 'healthy' || d.smartStatus === 'FAILED') {
          alerts.push({
            serverId: srv.id,
            serverName: srv.name,
            mount: d.mountpoint,
            detail:
              d.smartStatus === 'FAILED'
                ? 'SMART FAIL'
                : `${d.usedPercent}% used`,
            severity: d.health === 'critical' || d.smartStatus === 'FAILED' ? 'err' : 'warn',
          });
        }
      }
    }
    return alerts;
  }, [servers, hosts]);

  const offlineApps = useMemo(
    () => apps.filter((a) => appHealth[a.id]?.reachable === false),
    [apps, appHealth],
  );

  const offlineServers = useMemo(
    () => servers.filter((s) => hosts[s.id] && !hosts[s.id].online),
    [servers, hosts],
  );

  const meshPeers = useMemo(() => {
    const liveByIp = new Map<string, TailscaleLivePeer>();
    const liveByName = new Map<string, TailscaleLivePeer>();
    const liveByDnsPrefix = new Map<string, TailscaleLivePeer>();
    for (const lp of tailscaleLivePeers) {
      if (lp.tailscaleIp) liveByIp.set(lp.tailscaleIp, lp);
      if (lp.hostName) liveByName.set(lp.hostName.toLowerCase(), lp);
      if (lp.dnsName) {
        const prefix = lp.dnsName.split('.')[0]?.toLowerCase();
        if (prefix) liveByDnsPrefix.set(prefix, lp);
      }
    }

    const toLinkMode = (live?: TailscaleLivePeer): string | undefined => {
      if (!live) return undefined;
      if (!live.online) return 'Offline';
      if (live.isSelf) return 'Self';
      return live.curAddr ? 'Direct' : live.relay ? `DERP:${live.relay}` : 'Online';
    };

    if (tailscaleConfigPeers.length > 0) {
      const matchedIps = new Set<string>();
      const matchedDns = new Set<string>();
      const peers = tailscaleConfigPeers.map((cp) => {
        const live =
          liveByIp.get(cp.tailscaleIp) ||
          liveByDnsPrefix.get(cp.name.toLowerCase()) ||
          liveByName.get(cp.name.toLowerCase()) ||
          liveByDnsPrefix.get(cp.id.toLowerCase());
        if (live?.tailscaleIp) matchedIps.add(live.tailscaleIp);
        if (live?.dnsName) matchedDns.add(live.dnsName.toLowerCase());
        const serverTelemetry = hosts[cp.id];
        const online = live ? live.online : serverTelemetry?.online ?? false;
        return {
          id: cp.id,
          name: cp.name,
          ip: cp.tailscaleIp,
          os: cp.os,
          online,
          isSelf: Boolean(live?.isSelf),
          linkMode: online ? toLinkMode(live) : 'Offline',
        };
      });

      for (const lp of tailscaleLivePeers) {
        if (lp.tailscaleIp && matchedIps.has(lp.tailscaleIp)) continue;
        if (lp.dnsName && matchedDns.has(lp.dnsName.toLowerCase())) continue;
        const friendlyName =
          lp.hostName && lp.hostName.toLowerCase() !== 'localhost'
            ? lp.hostName
            : lp.dnsName?.split('.')[0] || lp.tailscaleIp || 'peer';
        peers.push({
          id: `live-${lp.tailscaleIp || friendlyName}`,
          name: friendlyName,
          ip: lp.tailscaleIp,
          os: lp.os,
          online: lp.online,
          isSelf: Boolean(lp.isSelf),
          linkMode: toLinkMode(lp),
        });
      }

      return peers;
    }

    return tailscaleLivePeers.map((lp) => ({
      id: `live-${lp.tailscaleIp || lp.hostName}`,
      name:
        lp.hostName && lp.hostName.toLowerCase() !== 'localhost'
          ? lp.hostName
          : lp.dnsName?.split('.')[0] || lp.tailscaleIp || 'peer',
      ip: lp.tailscaleIp,
      os: lp.os,
      online: lp.online,
      isSelf: Boolean(lp.isSelf),
      linkMode: toLinkMode(lp),
    }));
  }, [tailscaleLivePeers, tailscaleConfigPeers, hosts]);

  const renderPanelContent = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="shrink-0 h-14 px-4 border-b border-white/[0.07] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 ink-2 shrink-0" />
          <span className="text-xs font-semibold tracking-tight ink-1">Live Inspector</span>
        </div>
        <button
          type="button"
          onClick={isMobileDrawer ? onCloseMobile : onToggleOpen}
          title={isMobileDrawer ? 'Close panel' : 'Collapse right panel'}
          className="surface-chip rounded-xl p-1.5 ink-3 hover:ink-1 cursor-pointer"
          aria-label="Close live inspector"
        >
          {isMobileDrawer ? <X className="w-4 h-4" /> : <PanelRightClose className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 space-y-4">
        {/* 1. Host Consoles & Stack Integrations */}
        {(consoleNodes.length > 0 || integrationLinks.length > 0) && (
          <section className="space-y-2.5">
            {consoleNodes.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                    Host Consoles
                  </span>
                  <span className="font-mono text-[11px] ink-3">{consoleNodes.length} hosts</span>
                </div>
                <div className="space-y-1.5">
                  {consoleNodes.map(({ server: srv, url, label, icon }) => {
                    const accent = ACCENT_STYLES[srv.accent] || ACCENT_STYLES.sky;
                    const online = hosts[srv.id]?.online ?? false;
                    return (
                      <a
                        key={`console-${srv.id}`}
                        {...privacy.linkProps(url)}
                        title={privacy.enabled ? privacy.redactUrl(url) : url}
                        className="liquid-glass-subtle group flex items-center justify-between gap-2 rounded-2xl px-3 py-2 hover:border-white/25"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${accent.badge}`}>
                            <AppIcon name={icon} className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                  online ? 'bg-emerald-400' : 'bg-rose-400'
                                }`}
                              />
                              <span className="truncate text-xs font-semibold ink-1 group-hover:text-white">
                                {label} · {privacy.redactHostName(srv.id, srv.name)}
                              </span>
                            </div>
                            <span className="block truncate font-mono text-[11px] ink-3">
                              {privacy.redactText(hostPortLabel(url))}
                            </span>
                          </div>
                        </div>
                        <ExternalLink className="w-3.5 h-3.5 ink-3 group-hover:ink-1 shrink-0 transition" />
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            {integrationLinks.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <span className="block px-0.5 text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Control Planes
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {integrationLinks.map((item) => (
                    <a
                      key={item.id}
                      {...privacy.linkProps(item.url)}
                      title={
                        item.reason
                          ? `${privacy.redactUrl(item.url)} · ${privacy.redactText(item.reason)}`
                          : privacy.redactUrl(item.url)
                      }
                      className="surface-chip group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-2 hover:ink-1"
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            item.healthState === 'healthy' || item.healthState === 'basic'
                              ? 'bg-emerald-400'
                              : item.healthState === 'degraded'
                                ? 'bg-amber-400 animate-pulse'
                                : item.healthState === 'unreachable'
                                  ? 'bg-rose-400'
                                  : 'bg-zinc-500'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <ExternalLink className="w-2.5 h-2.5 opacity-55 group-hover:opacity-100 shrink-0" />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 2. Health & Image Updates Pulse */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider ink-3">
              Pulse & Updates
            </span>
            {upgradeableContainers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onInspectUpdates();
                  if (isMobileDrawer) onCloseMobile();
                }}
                className="text-[10.5px] font-medium text-amber-300 hover:underline cursor-pointer"
              >
                Inspect all →
              </button>
            )}
          </div>

          {upgradeableContainers.length === 0 &&
          diskAlerts.length === 0 &&
          offlineApps.length === 0 &&
          offlineServers.length === 0 ? (
            <div className="pill-ok flex items-center gap-2 rounded-2xl border px-3 py-2 text-[11px]">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>All hosts, mounts & apps nominal</span>
            </div>
          ) : (
            <div className="space-y-1.5">
              {offlineServers.map((s) => (
                <button
                  key={`down-srv-${s.id}`}
                  type="button"
                  onClick={() => {
                    onNavigateNodes(s.id);
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="pill-err flex w-full items-center justify-between gap-2 overflow-hidden rounded-xl border px-2.5 py-1.5 text-left text-[11px] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span className="truncate font-medium">Host offline: {s.name}</span>
                  </span>
                  <span className="font-mono text-[10px] opacity-80 shrink-0">{s.tailscaleIp}</span>
                </button>
              ))}

              {diskAlerts.map((da) => (
                <button
                  key={`disk-${da.serverId}-${da.mount}`}
                  type="button"
                  onClick={() => {
                    onNavigateNodes(da.serverId);
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className={`${
                    da.severity === 'err' ? 'pill-err' : 'pill-warn'
                  } flex w-full items-center justify-between gap-2 overflow-hidden rounded-xl border px-2.5 py-1.5 text-left text-[11px] cursor-pointer`}
                >
                  <span className="truncate min-w-0 flex-1 font-medium">
                    {da.serverName} · {da.mount}
                  </span>
                  <span className="font-mono text-[10px] shrink-0">{da.detail}</span>
                </button>
              ))}

              {offlineApps.slice(0, 3).map((app) => (
                <button
                  key={`app-down-${app.id}`}
                  type="button"
                  onClick={() => {
                    onNavigateApps();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="pill-err flex w-full items-center justify-between gap-2 overflow-hidden rounded-xl border px-2.5 py-1.5 text-left text-[11px] cursor-pointer"
                >
                  <span className="truncate min-w-0 flex-1 font-medium">Unreachable: {app.name}</span>
                  <span className="font-mono text-[10px] opacity-80 shrink-0">{app.serverId}</span>
                </button>
              ))}

              {upgradeableContainers.slice(0, 4).map((c) => {
                const upd = c.imageUpdate!;
                const label = formatImageUpdateLabel(upd, 'new digest');
                const copyKey = `upd-${c.id}`;
                return (
                  <button
                    key={copyKey}
                    type="button"
                    onClick={() => void copyText(copyKey, `docker pull ${c.image}`)}
                    title={`${c.name} (${label}) · Click to copy: docker pull ${privacy.redactText(c.image)}`}
                    className="pill-warn flex w-full items-center justify-between gap-2 overflow-hidden rounded-xl border px-2.5 py-1.5 text-left text-[11px] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 shrink-0 max-w-[56%]">
                      <ArrowUpCircle className="w-3 h-3 shrink-0" />
                      <span className="truncate font-medium">{c.name}</span>
                    </span>
                    <span className="inline-flex items-center justify-end gap-1 min-w-0 flex-1 font-mono text-[10px]">
                      <span className="truncate">{label}</span>
                      {copiedKey === copyKey ? (
                        <Check className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="w-2.5 h-2.5 opacity-60 shrink-0" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 3. Hot Workloads (Top CPU / RAM Containers + Instant Logs) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider ink-3">
              Active Workloads
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] ink-3">
              <Box className="w-3 h-3" />
              {containers.filter((c) => c.state === 'running').length}/{containers.length}
            </span>
          </div>

          {topContainers.length === 0 ? (
            <div className="surface-chip rounded-2xl px-3 py-3 text-[11px] ink-3 text-center">
              No running containers reported
            </div>
          ) : (
            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {topContainers.map((c) => {
                const cpuVal = c.cpuPercent ?? 0;
                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-white/[0.03] transition"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1.5 text-xs">
                        <span className="truncate font-medium ink-1">{c.name}</span>
                        <span className="font-mono text-[11px] ink-3 shrink-0">
                          {privacy.redactHostName(c.serverId, c.serverId)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] font-mono ink-2">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className="h-full rounded-full bg-zinc-300 transition-all duration-500"
                            style={{ width: `${Math.min(100, cpuVal)}%` }}
                          />
                        </div>
                        <span className="shrink-0 tabular-nums">
                          {c.cpuPercent !== null ? `${c.cpuPercent}%` : '—'}
                        </span>
                        <span className="shrink-0 ink-3 tabular-nums">
                          {c.memoryUsedMb !== null ? formatMemoryMb(c.memoryUsedMb) : ''}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        onOpenLogs(c.serverId, c.name);
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      title={`Stream logs for ${c.name}`}
                      className="surface-chip rounded-lg p-1.5 ink-3 hover:ink-1 shrink-0 cursor-pointer"
                    >
                      <ScrollText className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 4. Tailscale Mesh Matrix */}
        {meshPeers.length > 0 && (
          <section className="space-y-2 pb-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider ink-3">
                <Network className="w-3 h-3" />
                Tailnet Mesh
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] ink-3">
                  {meshPeers.filter((p) => p.online).length}/{meshPeers.length} online
                </span>
                {onOpenTailmesh && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenTailmesh();
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="text-[10.5px] font-medium text-emerald-300 hover:underline cursor-pointer"
                  >
                    Open Full Mesh →
                  </button>
                )}
              </div>
            </div>

            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {meshPeers.map((peer) => {
                const key = `ts-${peer.id}`;
                const dispPeerIp = privacy.redactIp(peer.ip);
                const dispPeerName = privacy.redactHostName(peer.id, peer.name);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void copyText(key, dispPeerIp)}
                    title={`Copy Tailscale IP ${dispPeerIp}`}
                    className="flex w-full items-center justify-between gap-2 overflow-hidden px-3 py-2 text-left hover:bg-white/[0.03] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {peer.online ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <span className="h-2.5 w-2.5 rounded-full bg-zinc-600 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium ink-1">{dispPeerName}</div>
                        <div className="truncate font-mono text-[11px] ink-3">{dispPeerIp}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {peer.linkMode && (
                        <span
                          className={`rounded-md px-1.5 py-0.5 font-mono text-[9.5px] border ${
                            !peer.online || peer.linkMode === 'Offline'
                              ? 'surface-chip ink-3'
                              : peer.linkMode === 'Self' || peer.linkMode === 'Direct'
                                ? 'pill-ok'
                                : peer.linkMode.startsWith('DERP')
                                  ? 'pill-warn'
                                  : 'surface-chip ink-2'
                          }`}
                        >
                          {privacy.redactText(peer.linkMode)}
                        </span>
                      )}
                      {copiedKey === key ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3 ink-3 opacity-50" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Collapsible Right Rail */}
      {open && (
        <aside className="hidden lg:flex w-[308px] xl:w-[324px] flex-col shrink-0 h-full overflow-hidden border-l border-white/[0.08] bg-[#0c0c0f]/95 backdrop-blur-md">
          {renderPanelContent(false)}
        </aside>
      )}

      {/* Mobile / Narrow Viewport Slide-over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end lg:hidden bg-black/60 backdrop-blur-xs"
          onClick={onCloseMobile}
          role="dialog"
          aria-modal="true"
          aria-label="Live inspector panel"
        >
          <aside
            className="h-full w-[320px] max-w-[90vw] overflow-hidden border-l border-white/[0.1] bg-[#0c0c0f] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {renderPanelContent(true)}
          </aside>
        </div>
      )}
    </>
  );
};
