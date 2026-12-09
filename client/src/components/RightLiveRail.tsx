import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Box,
  Check,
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
import { AppIcon } from './AppIcon';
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

  const quickLaunchLinks = useMemo(() => {
    const items: Array<{
      id: string;
      label: string;
      url: string;
      icon: string;
      dotClass: string;
      title: string;
    }> = [];

    for (const s of servers) {
      const url = s.externalLinks?.consoleUrl || s.externalLinks?.casaosUrl;
      if (!url) continue;
      const consoleLabel = s.externalLinks?.consoleLabel || (s.externalLinks?.casaosUrl ? 'CasaOS' : 'Console');
      const online = hosts[s.id]?.online ?? false;
      items.push({
        id: `console-${s.id}`,
        label: consoleLabel,
        url,
        icon: s.externalLinks?.consoleIcon || 'layout-grid',
        dotClass: online ? 'bg-emerald-400' : 'bg-rose-400',
        title: `${consoleLabel} (${privacy.redactHostName(s.id, s.name)}) · ${privacy.redactUrl(url)}`,
      });
    }

    const candidates: Array<{ id: string; label: string; url?: string; icon: string }> = [
      { id: 'beszel', label: 'Beszel', url: integrations.beszelUrl, icon: 'activity' },
      { id: 'dozzle', label: 'Dozzle', url: integrations.dozzleUrl, icon: 'scroll-text' },
      { id: 'uptime-kuma', label: 'Kuma', url: integrations.uptimeKumaUrl, icon: 'heart-pulse' },
      { id: 'portainer', label: 'Portainer', url: integrations.portainerUrl, icon: 'container' },
      { id: 'wud', label: 'WUD', url: integrations.wudUrl, icon: 'refresh-cw' },
      { id: 'ntfy', label: 'ntfy', url: integrations.ntfyUrl, icon: 'bell' },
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
      const dotClass =
        healthState === 'healthy' || healthState === 'basic'
          ? 'bg-emerald-400'
          : healthState === 'degraded'
            ? 'bg-amber-400 animate-pulse'
            : healthState === 'unreachable'
              ? 'bg-rose-400'
              : 'bg-zinc-500';
      items.push({
        id: `int-${c.id}`,
        label: c.label,
        url: c.url,
        icon: c.icon,
        dotClass,
        title: h?.reason ? `${privacy.redactUrl(c.url)} · ${privacy.redactText(h.reason)}` : privacy.redactUrl(c.url),
      });
    }
    return items;
  }, [servers, hosts, integrations, apps, appHealth, privacy]);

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

  const hasAlerts =
    upgradeableContainers.length > 0 ||
    diskAlerts.length > 0 ||
    offlineApps.length > 0 ||
    offlineServers.length > 0;

  const renderPanelContent = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="shrink-0 h-14 px-4 border-b border-white/[0.06] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 ink-2 shrink-0" />
          <span className="text-[13px] font-semibold tracking-tight ink-1">Live Inspector</span>
        </div>
        <button
          type="button"
          onClick={isMobileDrawer ? onCloseMobile : onToggleOpen}
          title={isMobileDrawer ? 'Close panel' : 'Collapse inspector'}
          className="rounded-xl p-1.5 ink-3 hover:bg-white/[0.06] hover:ink-1 cursor-pointer transition"
          aria-label="Close live inspector"
        >
          {isMobileDrawer ? <X className="w-4 h-4" /> : <PanelRightClose className="w-4 h-4" />}
        </button>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-5">
        {/* 1. System Pulse (Actionable Alerts & Upgrades) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-medium ink-3">System Pulse</span>
            {upgradeableContainers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onInspectUpdates();
                  if (isMobileDrawer) onCloseMobile();
                }}
                className="text-xs font-medium text-amber-300 hover:underline cursor-pointer"
              >
                All updates →
              </button>
            )}
          </div>

          {!hasAlerts ? (
            <div className="pill-ok flex items-center gap-2 rounded-xl border px-3 py-2 text-xs">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>All hosts, mounts & apps nominal</span>
            </div>
          ) : (
            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {offlineServers.map((s) => (
                <button
                  key={`down-srv-${s.id}`}
                  type="button"
                  onClick={() => {
                    onNavigateNodes(s.id);
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-rose-300 hover:bg-white/[0.04] cursor-pointer transition"
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate font-medium">Offline: {privacy.redactHostName(s.id, s.name)}</span>
                  </span>
                  <span className="font-mono text-[11px] opacity-80 shrink-0">{privacy.redactIp(s.tailscaleIp)}</span>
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
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-white/[0.04] cursor-pointer transition ${
                    da.severity === 'err' ? 'text-rose-300' : 'text-amber-300'
                  }`}
                >
                  <span className="truncate font-medium">
                    {privacy.redactHostName(da.serverId, da.serverName)} · {privacy.redactPath(da.mount)}
                  </span>
                  <span className="font-mono text-[11px] shrink-0">{da.detail}</span>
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
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-rose-300 hover:bg-white/[0.04] cursor-pointer transition"
                >
                  <span className="truncate font-medium">Unreachable: {privacy.redactText(app.name)}</span>
                  <span className="font-mono text-[11px] opacity-75 shrink-0">
                    {privacy.redactHostName(app.serverId, app.serverId)}
                  </span>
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
                    title={`${c.name} (${label}) · Copy: docker pull ${privacy.redactText(c.image)}`}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-amber-200 hover:bg-white/[0.04] cursor-pointer transition"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 max-w-[56%]">
                      <ArrowUpCircle className="w-3.5 h-3.5 shrink-0 text-amber-300" />
                      <span className="truncate font-medium">{c.name}</span>
                    </span>
                    <span className="inline-flex items-center justify-end gap-1 min-w-0 font-mono text-[11px]">
                      <span className="truncate">{label}</span>
                      {copiedKey === copyKey ? (
                        <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-55 shrink-0" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. Top Running Workloads */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-medium ink-3">Top Workloads</span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] ink-3 tabular-nums">
              <Box className="w-3.5 h-3.5" />
              {containers.filter((c) => c.state === 'running').length}/{containers.length}
            </span>
          </div>

          {topContainers.length === 0 ? (
            <div className="liquid-glass-subtle rounded-2xl px-3 py-3 text-xs ink-3 text-center">
              No running containers reported
            </div>
          ) : (
            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {topContainers.map((c) => {
                const cpuVal = c.cpuPercent ?? 0;
                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2.5 px-3 py-2.5 hover:bg-white/[0.03] transition"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium ink-1">{c.name}</span>
                        <span className="font-mono text-[11px] ink-3 shrink-0 tabular-nums">
                          {c.cpuPercent !== null ? `${c.cpuPercent}%` : '—'}
                          {c.memoryUsedMb !== null ? ` · ${formatMemoryMb(c.memoryUsedMb)}` : ''}
                        </span>
                      </div>
                      <div className="h-[2.5px] w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-zinc-300/85 transition-all duration-500"
                          style={{ width: `${Math.min(100, cpuVal)}%` }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        onOpenLogs(c.serverId, c.name);
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      title={`Stream logs for ${c.name}`}
                      className="rounded-lg p-1.5 ink-3 hover:bg-white/[0.08] hover:ink-1 shrink-0 cursor-pointer transition"
                    >
                      <ScrollText className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 3. Unified Quick Launch (Consoles + Global Tools) */}
        {quickLaunchLinks.length > 0 && (
          <section className="space-y-2">
            <span className="block px-0.5 text-xs font-medium ink-3">Quick Launch</span>
            <div className="grid grid-cols-2 gap-1.5">
              {quickLaunchLinks.map((item) => (
                <a
                  key={item.id}
                  {...privacy.linkProps(item.url)}
                  title={item.title}
                  className="liquid-glass-subtle group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-xs font-medium ink-2 hover:bg-white/[0.07] hover:ink-1 transition"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${item.dotClass}`} />
                    <AppIcon name={item.icon} className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <ExternalLink className="w-3 h-3 opacity-45 group-hover:opacity-100 shrink-0 transition" />
                </a>
              ))}
            </div>
          </section>
        )}

        {/* 4. Tailnet Mesh Quick Status */}
        {meshPeers.length > 0 && (
          <section className="space-y-2 pb-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium ink-3">
                <Network className="w-3.5 h-3.5" />
                Tailnet ({meshPeers.filter((p) => p.online).length}/{meshPeers.length})
              </span>
              {onOpenTailmesh && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenTailmesh();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="text-xs font-medium text-emerald-300 hover:underline cursor-pointer"
                >
                  Full Mesh →
                </button>
              )}
            </div>

            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {meshPeers.map((peer) => {
                const key = `ts-${peer.id}`;
                const dispPeerIp = privacy.redactIp(peer.ip);
                const dispPeerName = privacy.redactHostName(peer.id, peer.name);
                const isDirect = peer.linkMode === 'Self' || peer.linkMode === 'Direct';
                const isDerp = Boolean(peer.linkMode?.startsWith('DERP'));
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void copyText(key, dispPeerIp)}
                    title={`Copy ${dispPeerIp}`}
                    className="flex w-full items-center justify-between gap-2 overflow-hidden px-3 py-2 text-left hover:bg-white/[0.035] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          peer.online
                            ? isDerp
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                            : 'bg-zinc-600'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium ink-1">{dispPeerName}</div>
                        <div className="truncate font-mono text-[11px] ink-3">{dispPeerIp}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {peer.linkMode && (
                        <span
                          className={`font-mono text-[11px] ${
                            !peer.online || peer.linkMode === 'Offline'
                              ? 'ink-3'
                              : isDirect
                                ? 'text-emerald-300'
                                : isDerp
                                  ? 'text-amber-300'
                                  : 'ink-2'
                          }`}
                        >
                          {privacy.redactText(peer.linkMode)}
                        </span>
                      )}
                      {copiedKey === key && <Check className="w-3 h-3 text-emerald-400" />}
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
        <aside className="glass-rail hidden lg:flex w-[304px] xl:w-[320px] flex-col shrink-0 h-full overflow-hidden border-l border-white/[0.08]">
          {renderPanelContent(false)}
        </aside>
      )}

      {/* Mobile / Narrow Viewport Slide-over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end lg:hidden bg-black/55 backdrop-blur-sm"
          onClick={onCloseMobile}
          role="dialog"
          aria-modal="true"
          aria-label="Live inspector panel"
        >
          <aside
            className="glass-rail h-full w-[320px] max-w-[90vw] overflow-hidden border-l border-white/[0.1] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {renderPanelContent(true)}
          </aside>
        </div>
      )}
    </>
  );
};
