import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Box,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Network,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Terminal,
} from 'lucide-react';
import type { ContainerInfo, HostTelemetry, SanitizedServerConfig } from '../../../shared/types';

interface ServersAndDisksProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  selectedHostFilter: string | null;
  activeTab: 'nodes' | 'containers';
  dozzleUrl?: string;
  wudUrl?: string;
  onChangeTab: (tab: 'nodes' | 'containers') => void;
  onSelectHostFilter: (hostId: string | null) => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onBrowseFiles: (serverId: string, path?: string) => void;
  onCheckUpdates: () => Promise<void>;
}

export const ServersAndDisks: React.FC<ServersAndDisksProps> = ({
  servers,
  hosts,
  containers,
  selectedHostFilter,
  activeTab,
  dozzleUrl,
  wudUrl,
  onChangeTab,
  onSelectHostFilter,
  onOpenLogs,
  onOpenTerminal,
  onBrowseFiles,
  onCheckUpdates,
}) => {
  const [query, setQuery] = useState('');
  const [onlyUpgrades, setOnlyUpgrades] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const upgradeableContainers = useMemo(
    () =>
      containers.filter(
        (c) =>
          c.imageUpdate?.status === 'update-available' &&
          (!selectedHostFilter || c.serverId === selectedHostFilter),
      ),
    [containers, selectedHostFilter],
  );

  const filteredContainers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return containers.filter((c) => {
      if (selectedHostFilter && c.serverId !== selectedHostFilter) return false;
      if (onlyUpgrades && c.imageUpdate?.status !== 'update-available') return false;
      if (
        q &&
        !c.name.toLowerCase().includes(q) &&
        !c.image.toLowerCase().includes(q) &&
        !(c.project || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [containers, selectedHostFilter, onlyUpgrades, query]);

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      await onCheckUpdates();
    } finally {
      setCheckingUpdates(false);
    }
  };

  const copyPullCmd = async (c: ContainerInfo) => {
    try {
      await navigator.clipboard.writeText(`docker pull ${c.image}`);
      setCopiedId(c.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="surface-chip inline-flex items-center gap-1 rounded-2xl p-1">
          <button
            type="button"
            onClick={() => onChangeTab('nodes')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
              activeTab === 'nodes' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            Storage & Disks
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('containers')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
              activeTab === 'containers' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
            }`}
          >
            <Box className="w-3.5 h-3.5" />
            Containers ({containers.length})
            {upgradeableContainers.length > 0 && (
              <span className="pill-warn rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none">
                {upgradeableContainers.length}
              </span>
            )}
          </button>
        </div>

        {selectedHostFilter && (
          <button
            type="button"
            onClick={() => onSelectHostFilter(null)}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
          >
            Host: <span className="font-mono">{selectedHostFilter}</span>
            <span aria-hidden="true" className="ink-3">×</span>
          </button>
        )}
      </div>

      {/* SUB-TAB 1: STORAGE & DISKS */}
      {activeTab === 'nodes' && (
        <section key="nodes" className="@container liquid-glass animate-panel-in rounded-3xl p-4 sm:p-5 space-y-3.5">
          {servers.map((srv) => {
            const telemetry = hosts[srv.id];
            const disks = telemetry?.disks || [];
            const isFiltered = selectedHostFilter === srv.id;

            return (
              <div
                key={srv.id}
                onClick={() => onSelectHostFilter(isFiltered ? null : srv.id)}
                className={`liquid-glass-subtle rounded-2xl p-4 space-y-3 transition cursor-pointer ${
                  isFiltered ? 'ring-1 ring-white/45 border-white/35' : 'hover:border-white/20'
                }`}
              >
                {/* Host Storage Header */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span
                      title={telemetry?.online ? 'Online' : 'Offline'}
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        telemetry?.online ? 'bg-emerald-400' : 'bg-rose-400'
                      }`}
                    />
                    <Server className="w-4 h-4 ink-2 shrink-0" />
                    <span className="text-sm font-semibold ink-1">{srv.name}</span>
                    <span
                      className="surface-chip rounded-lg px-2 py-0.5 font-mono text-[11px] ink-2"
                      title={srv.hostname}
                    >
                      {srv.tailscaleIp}
                    </span>
                    <span
                      className="hidden sm:inline-flex items-center gap-1 text-[11px] ink-3"
                      title={`${srv.os} · ${srv.arch}`}
                    >
                      <Cpu className="w-3 h-3" />
                      {srv.specs.cpuModel} ({srv.specs.cores}C · {srv.specs.memoryGb}G)
                    </span>
                    {telemetry?.loadAvg && (
                      <span className="hidden md:inline font-mono text-[10.5px] ink-3" title="1m / 5m / 15m load average">
                        load {telemetry.loadAvg[0]}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {srv.externalLinks?.casaosUrl && (
                      <a
                        href={srv.externalLinks.casaosUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="badge-sky inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium hover:brightness-110 transition"
                        title={`Open CasaOS on ${srv.name}`}
                      >
                        <LayoutGrid className="w-3 h-3" />
                        CasaOS
                        <ExternalLink className="w-2.5 h-2.5 opacity-75" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onBrowseFiles(srv.id);
                      }}
                      className="surface-chip inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ink-1 cursor-pointer"
                      title={`Browse files on ${srv.name}`}
                    >
                      <FolderOpen className="w-3 h-3 ink-2" /> Files
                    </button>
                    {srv.sshEnabled && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenTerminal(srv);
                        }}
                        className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                        title={`SSH into ${srv.name}`}
                      >
                        <Terminal className="w-3 h-3 ink-2" /> SSH
                      </button>
                    )}
                  </div>
                </div>

                {/* Disks & Network Mounts Grid */}
                {disks.length === 0 ? (
                  <p className="text-xs ink-3">
                    {telemetry?.online ? 'No mounted block disks reported' : 'Host offline — storage data unavailable'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 @md:grid-cols-2 @[820px]:grid-cols-3 gap-2.5">
                    {disks.map((disk) => {
                      const healthClass =
                        disk.health === 'critical'
                          ? 'pill-err'
                          : disk.health === 'warning'
                            ? 'pill-warn'
                            : 'pill-ok';

                      const barGrad =
                        disk.health === 'critical'
                          ? 'from-rose-600 to-rose-400'
                          : disk.health === 'warning'
                            ? 'from-amber-600 to-amber-400'
                            : 'from-emerald-600 to-emerald-400';

                      return (
                        <div
                          key={`${srv.id}-${disk.mountpoint}`}
                          title={`${disk.filesystem} (${disk.fsType || 'block'})`}
                          className="surface-chip rounded-xl p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {disk.isNetworkMount ? (
                                <Network className="w-3.5 h-3.5 ink-2 shrink-0" />
                              ) : (
                                <HardDrive className="w-3.5 h-3.5 ink-2 shrink-0" />
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onBrowseFiles(srv.id, disk.mountpoint);
                                }}
                                title={`Browse ${disk.mountpoint} in Files`}
                                className="truncate font-mono text-xs font-semibold ink-1 hover:underline cursor-pointer text-left"
                              >
                                {disk.mountpoint}
                              </button>
                            </div>

                            <span
                              title={`Disk health: ${disk.smartStatus || disk.health}`}
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${healthClass}`}
                            >
                              {disk.health === 'healthy' ? (
                                <CheckCircle2 className="w-2.5 h-2.5" />
                              ) : (
                                <AlertTriangle className="w-2.5 h-2.5" />
                              )}
                              {disk.smartStatus === 'PASSED'
                                ? 'SMART OK'
                                : disk.smartStatus === 'FAILED'
                                  ? 'SMART FAIL'
                                  : disk.isNetworkMount
                                    ? 'NFS4'
                                    : disk.health}
                            </span>
                          </div>

                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className={`h-full rounded-full bg-gradient-to-r ${barGrad} transition-all duration-500`}
                              style={{ width: `${Math.min(100, disk.usedPercent)}%` }}
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono ink-3">
                            <span className="truncate">{disk.filesystem}</span>
                            <span className="shrink-0 ink-2">
                              {disk.usedGb}/{disk.totalGb} GB ({disk.usedPercent}%)
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* SUB-TAB 2: CONTAINERS & UPDATES */}
      {activeTab === 'containers' && (
        <section key="containers" className="@container liquid-glass animate-panel-in rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="surface-chip flex flex-wrap items-center gap-1 rounded-2xl p-1">
              <button
                type="button"
                onClick={() => onSelectHostFilter(null)}
                className={`rounded-xl px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  selectedHostFilter === null ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                All
              </button>
              {servers
                .filter((s) => s.dockerEnabled)
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectHostFilter(selectedHostFilter === s.id ? null : s.id)}
                    className={`rounded-xl px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      selectedHostFilter === s.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              <button
                type="button"
                onClick={() => setOnlyUpgrades((u) => !u)}
                className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-medium cursor-pointer transition border ${
                  onlyUpgrades
                    ? 'pill-warn'
                    : 'border-transparent text-amber-300 hover:bg-amber-400/10'
                }`}
              >
                <ArrowUpCircle className="w-3 h-3" />
                Updates ({upgradeableContainers.length})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter containers..."
                  className="surface-chip rounded-2xl pl-8 pr-3 py-1.5 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-white/30"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleCheckUpdates()}
                disabled={checkingUpdates}
                title="Check registries / WUD for newer container tags"
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ink-2 ${checkingUpdates ? 'animate-spin' : ''}`} />
                Check
              </button>

              {wudUrl && (
                <a
                  href={wudUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  WUD <ExternalLink className="w-3 h-3" />
                </a>
              )}

              {dozzleUrl && (
                <a
                  href={dozzleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  Dozzle <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {/* Pending Upgrades Strip */}
          {upgradeableContainers.length > 0 && (
            <div className="pill-warn rounded-2xl border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <ArrowUpCircle className="w-4 h-4" />
                  {upgradeableContainers.length} image update{upgradeableContainers.length === 1 ? '' : 's'} ready
                </div>
                <span className="text-[10.5px] opacity-80">Click badge to copy pull command</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {upgradeableContainers.map((c) => {
                  const upd = c.imageUpdate!;
                  const label =
                    upd.latestTag && upd.latestTag !== upd.currentTag
                      ? `${upd.currentTag} → ${upd.latestTag}`
                      : `new :${upd.currentTag}`;
                  return (
                    <button
                      key={`up-${c.id}`}
                      type="button"
                      onClick={() => void copyPullCmd(c)}
                      title={`Copy: docker pull ${c.image}`}
                      className="surface-chip inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] ink-1 cursor-pointer"
                    >
                      <span className="font-semibold">{c.name}</span>
                      <span className="font-mono text-[10.5px] text-amber-300 font-medium">{label}</span>
                      {copiedId === c.id ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-60" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {filteredContainers.length === 0 ? (
            <div className="surface-chip rounded-2xl p-8 text-center text-xs ink-3 space-y-2.5">
              <p>No containers match the current filters.</p>
              {(selectedHostFilter || onlyUpgrades || query.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectHostFilter(null);
                    setOnlyUpgrades(false);
                    setQuery('');
                  }}
                  className="liquid-pill rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 @md:grid-cols-2 @[820px]:grid-cols-3 gap-2.5 max-h-[calc(100vh-290px)] min-h-[360px] overflow-y-auto pr-1">
              {filteredContainers.map((c) => {
                const running = c.state === 'running';
                const upd = c.imageUpdate;
                const containerTooltip = `${c.image}\n${c.status}${c.ports.length ? `\nPorts: ${c.ports.slice(0, 4).join(', ')}` : ''}`;
                return (
                  <div
                    key={c.id}
                    title={containerTooltip}
                    className="liquid-glass-subtle flex items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5 hover:border-white/20"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            running ? 'bg-emerald-400' : 'bg-rose-400'
                          }`}
                        />
                        <span className="truncate text-xs font-semibold ink-1">{c.name}</span>
                        <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3 shrink-0">
                          {c.serverId}
                        </span>
                        {upd?.status === 'update-available' && (
                          <span
                            title="Newer image available"
                            className="pill-warn inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium border shrink-0"
                          >
                            <ArrowUpCircle className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>

                      <p className="truncate font-mono text-[10px] ink-3">{c.image}</p>

                      {/* Compact Visual CPU & RAM Mini-Bars */}
                      <div className="flex items-center gap-3 text-[10px] font-mono ink-2">
                        <div className="flex items-center gap-1.5 flex-1">
                          <span className="ink-3">CPU</span>
                          <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className="h-full rounded-full bg-zinc-300 transition-all duration-500"
                              style={{ width: `${Math.min(100, c.cpuPercent ?? 0)}%` }}
                            />
                          </div>
                          <span>{c.cpuPercent ?? '—'}%</span>
                        </div>
                        <span className="shrink-0 ink-3">{c.memoryUsedMb ?? '—'} MiB</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenLogs(c.serverId, c.name)}
                      title="Stream container logs"
                      className="liquid-pill inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-medium shrink-0 cursor-pointer"
                    >
                      <ScrollText className="w-3 h-3 ink-2" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
