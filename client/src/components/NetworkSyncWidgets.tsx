import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  FolderSync,
  Globe,
  KeyRound,
  RefreshCw,
  Shield,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import type { AdGuardStatsSnapshot, SyncthingStatsSnapshot } from '../../../shared/types';
import { DetailSideCard } from './DetailSideCard';
import { usePrivacy } from '../utils/privacy';

interface NetworkSyncWidgetsProps {
  adguard?: AdGuardStatsSnapshot;
  syncthing?: SyncthingStatsSnapshot;
  onConfigureSecret?: (insightType: 'adguard' | 'syncthing') => void;
  onRunDiagnostics?: (category: 'dns-tailscale' | 'syncthing-edge') => void;
}

const QuerySeriesMiniChart: React.FC<{
  queries: number[];
  blocked: number[];
}> = ({ queries, blocked }) => {
  const count = Math.min(queries.length, 24);
  if (count === 0) return null;
  const qSlice = queries.slice(-count);
  const bSlice = blocked.slice(-count);
  const maxQ = Math.max(1, ...qSlice);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] ink-3">
        <span>Recent Query Volume vs Blocked</span>
        <div className="flex items-center gap-3 shrink-0">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-sky-400/70" /> Allowed
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-400" /> Blocked
          </span>
        </div>
      </div>
      <div
        className="flex h-14 items-end gap-1 rounded-xl surface-chip px-2.5 py-2"
        aria-label="AdGuard query and block activity chart"
      >
        {qSlice.map((qVal, i) => {
          const bVal = bSlice[i] ?? 0;
          const totalH = Math.max(8, Math.round((qVal / maxQ) * 100));
          const blockedShare = qVal > 0 ? Math.min(100, Math.round((bVal / qVal) * 100)) : 0;
          return (
            <div
              key={i}
              title={`${qVal.toLocaleString()} queries (${bVal.toLocaleString()} blocked)`}
              className="flex-1 flex flex-col justify-end h-full min-w-[3px]"
            >
              <div
                className="w-full rounded-sm overflow-hidden bg-sky-400/35 flex flex-col justify-end"
                style={{ height: `${totalH}%` }}
              >
                <div
                  className="w-full bg-emerald-400"
                  style={{ height: `${blockedShare}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * Compact AdGuard Home DNS & Syncthing Sync widgets with full inspector side-cards.
 */
export const NetworkSyncWidgets: React.FC<NetworkSyncWidgetsProps> = ({
  adguard,
  syncthing,
  onConfigureSecret,
  onRunDiagnostics,
}) => {
  const privacy = usePrivacy();
  const [adguardOpen, setAdguardOpen] = useState(false);
  const [syncthingOpen, setSyncthingOpen] = useState(false);

  if (!adguard && !syncthing) return null;

  return (
    <>
      <section className="@container space-y-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight ink-1">
            DNS & Sync Engines
          </h2>
          <span className="hidden sm:inline text-[11px] ink-3">
            Click either card for breakdown & top domains
          </span>
        </div>

        <div className="grid grid-cols-1 @[47.5rem]:grid-cols-2 gap-4">
          {adguard && (
            <article
              onClick={() => setAdguardOpen(true)}
              className="liquid-glass card-interactive rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="badge-mint flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border">
                    <Shield className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold ink-1 truncate">
                        AdGuard Home DNS
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          adguard.status === 'ok'
                            ? 'pill-ok'
                            : adguard.status === 'auth-needed' || adguard.status === 'degraded'
                              ? 'pill-warn'
                              : 'pill-err'
                        }`}
                      >
                        {adguard.status === 'ok'
                          ? adguard.protectionEnabled === false
                            ? 'Paused'
                            : 'Protected'
                          : adguard.status === 'auth-needed'
                            ? 'Auth Needed'
                            : adguard.status === 'degraded'
                              ? 'Degraded'
                              : 'Offline'}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs ink-3">
                      {privacy.redactHostName(adguard.serverId, adguard.serverId)}
                      {adguard.version ? ` · ${adguard.version}` : ''}
                      {adguard.ratelimit !== undefined
                        ? ` · ratelimit: ${adguard.ratelimit}/s`
                        : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {adguard.ratelimitWarning && (
                    <span
                      title={adguard.ratelimitWarning}
                      className="pill-warn inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                    >
                      <AlertTriangle className="w-3 h-3" /> Rate limit
                    </span>
                  )}
                  <ArrowUpRight className="w-4 h-4 ink-3" />
                </div>
              </div>

              {adguard.status === 'auth-needed' ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl pill-warn border px-3 py-2 text-xs"
                >
                  <span>{privacy.redactText(adguard.summary)}</span>
                  {onConfigureSecret && (
                    <button
                      type="button"
                      onClick={() => onConfigureSecret('adguard')}
                      className="inline-flex items-center gap-1 rounded-full liquid-pill px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> Configure Credentials
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-3">
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Total Queries</span>
                    <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                      {adguard.totalQueries !== undefined
                        ? adguard.totalQueries.toLocaleString()
                        : '—'}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Blocked</span>
                    <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold text-emerald-400 tabular-nums">
                      {adguard.blockedPercent !== undefined
                        ? `${adguard.blockedPercent}%`
                        : '—'}
                      {adguard.blockedFiltering !== undefined && (
                        <span className="hidden sm:inline ml-1 text-[11px] ink-3 font-normal">
                          ({adguard.blockedFiltering.toLocaleString()})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Avg Latency</span>
                    <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                      {adguard.avgProcessingMs !== undefined
                        ? `${adguard.avgProcessingMs} ms`
                        : '—'}
                    </span>
                  </div>
                </div>
              )}

              {adguard.dnsQueriesSeries && adguard.dnsQueriesSeries.length > 0 && (
                <QuerySeriesMiniChart
                  queries={adguard.dnsQueriesSeries}
                  blocked={adguard.blockedSeries || []}
                />
              )}
            </article>
          )}

          {syncthing && (
            <article
              onClick={() => setSyncthingOpen(true)}
              className="liquid-glass card-interactive rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="badge-sky flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border">
                    <FolderSync className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold ink-1 truncate">
                        Syncthing Mesh Sync
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          syncthing.status === 'ok'
                            ? 'pill-ok'
                            : syncthing.status === 'auth-needed' || syncthing.status === 'degraded'
                              ? 'pill-warn'
                              : 'pill-err'
                        }`}
                      >
                        {syncthing.status === 'ok'
                          ? 'In Sync'
                          : syncthing.status === 'auth-needed'
                            ? 'API Key Needed'
                            : syncthing.status === 'degraded'
                              ? 'Syncing'
                              : 'Offline'}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs ink-3">
                      {privacy.redactHostName(syncthing.serverId, syncthing.nodeName)}
                      {syncthing.version ? ` · ${syncthing.version}` : ''}
                      {syncthing.edgeSyncTarget
                        ? ` · Edge (${privacy.redactText(syncthing.edgeSyncTarget)}): ${syncthing.edgeSyncRunning ? 'active' : 'stopped'}`
                        : ''}
                    </p>
                  </div>
                </div>
                <ArrowUpRight className="w-4 h-4 ink-3 shrink-0" />
              </div>

              {syncthing.status === 'auth-needed' ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl pill-warn border px-3 py-2 text-xs"
                >
                  <span>{privacy.redactText(syncthing.summary)}</span>
                  {onConfigureSecret && (
                    <button
                      type="button"
                      onClick={() => onConfigureSecret('syncthing')}
                      className="inline-flex items-center gap-1 rounded-full liquid-pill px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> Add SYNCTHING_API_KEY
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-3">
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Completion</span>
                    <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                      {syncthing.overallCompletionPercent !== undefined
                        ? `${syncthing.overallCompletionPercent}%`
                        : '100%'}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Peers Online</span>
                    <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                      {syncthing.connectedDevices}/{syncthing.totalDevices}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] ink-3">Out-of-Sync</span>
                    <span
                      className={`block truncate font-mono text-[13px] sm:text-sm font-semibold tabular-nums ${
                        syncthing.outOfSyncItems > 0 ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {syncthing.outOfSyncItems} items
                    </span>
                  </div>
                </div>
              )}

              {syncthing.folders.length > 0 && (
                <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
                  {syncthing.folders.slice(0, 2).map((folder) => (
                    <div key={folder.id} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="truncate font-medium ink-2">
                          {privacy.redactText(folder.label)}
                        </span>
                        <span className="font-mono ink-3 shrink-0 tabular-nums">
                          {folder.completionPercent}% · {folder.state}
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            folder.completionPercent >= 100
                              ? 'bg-emerald-400'
                              : 'bg-sky-400'
                          }`}
                          style={{ width: `${Math.min(100, folder.completionPercent)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          )}
        </div>
      </section>

      {/* Full AdGuard DNS Stats Drawer */}
      {adguard && (
        <DetailSideCard
          open={adguardOpen}
          onClose={() => setAdguardOpen(false)}
          title="AdGuard Home DNS Analytics"
          subtitle={`${privacy.redactHostName(adguard.serverId, adguard.serverId)} · ${adguard.summary}`}
          footer={
            <>
              <a
                {...privacy.linkProps(adguard.url)}
                title={privacy.redactUrl(adguard.url)}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
              >
                Open AdGuard WebUI <ExternalLink className="w-3.5 h-3.5" />
              </a>
              {onRunDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    setAdguardOpen(false);
                    onRunDiagnostics('dns-tailscale');
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> Run DNS Doctor
                </button>
              )}
              {onConfigureSecret && (
                <button
                  type="button"
                  onClick={() => {
                    setAdguardOpen(false);
                    onConfigureSecret('adguard');
                  }}
                  className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" /> Credentials
                </button>
              )}
            </>
          }
        >
          {adguard.ratelimitWarning && (
            <div className="rounded-xl pill-warn border p-3 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{adguard.ratelimitWarning}</span>
            </div>
          )}

          <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="ink-3">Protection Status</span>
              <span className="font-mono font-semibold ink-1">
                {adguard.protectionEnabled === false ? 'Paused' : 'Active'} · Port :{adguard.dnsPort ?? 53}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="ink-3">Rate Limit</span>
              <span
                className={`font-mono font-semibold ${
                  (adguard.ratelimit ?? 0) > 0 ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {adguard.ratelimit !== undefined ? `${adguard.ratelimit}/s` : 'Unknown'}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="ink-3">Queries / Blocked</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">
                {adguard.totalQueries?.toLocaleString() ?? '—'} ·{' '}
                {adguard.blockedFiltering?.toLocaleString() ?? '—'} ({adguard.blockedPercent ?? 0}%)
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="ink-3">Avg Processing</span>
              <span className="font-mono font-semibold ink-1 tabular-nums">
                {adguard.avgProcessingMs !== undefined ? `${adguard.avgProcessingMs} ms` : '—'}
              </span>
            </div>
          </div>

          {adguard.dnsQueriesSeries && adguard.dnsQueriesSeries.length > 0 && (
            <QuerySeriesMiniChart
              queries={adguard.dnsQueriesSeries}
              blocked={adguard.blockedSeries || []}
            />
          )}

          {adguard.topQueriedDomains && adguard.topQueriedDomains.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">Top Queried Domains</h4>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
                {adguard.topQueriedDomains.map((d) => (
                  <div key={d.name} className="flex items-center justify-between gap-2 px-4 py-2">
                    <span className="truncate font-mono ink-1">{privacy.redactText(d.name)}</span>
                    <span className="font-mono ink-2 shrink-0 tabular-nums">{d.count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {adguard.topBlockedDomains && adguard.topBlockedDomains.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">Top Blocked Domains</h4>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
                {adguard.topBlockedDomains.map((d) => (
                  <div key={d.name} className="flex items-center justify-between gap-2 px-4 py-2">
                    <span className="truncate font-mono text-rose-400">{privacy.redactText(d.name)}</span>
                    <span className="font-mono ink-2 shrink-0 tabular-nums">{d.count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {adguard.topClients && adguard.topClients.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">Top DNS Clients</h4>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
                {adguard.topClients.map((c) => (
                  <div key={c.name} className="flex items-center justify-between gap-2 px-4 py-2">
                    <span className="truncate font-mono ink-1">{privacy.redactIp(c.name)}</span>
                    <span className="font-mono ink-2 shrink-0 tabular-nums">{c.count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {adguard.upstreamServers && adguard.upstreamServers.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">Upstream Resolvers</h4>
              <div className="liquid-glass-subtle rounded-2xl p-3 space-y-1 text-xs font-mono ink-2">
                {adguard.upstreamServers.map((up) => (
                  <div key={up} className="truncate flex items-center gap-1.5">
                    <Globe className="w-3 h-3 ink-3 shrink-0" />
                    <span>{privacy.redactText(up)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </DetailSideCard>
      )}

      {/* Full Syncthing Drawer */}
      {syncthing && (
        <DetailSideCard
          open={syncthingOpen}
          onClose={() => setSyncthingOpen(false)}
          title="Syncthing Mesh Status"
          subtitle={`${privacy.redactHostName(syncthing.serverId, syncthing.nodeName)} · ${syncthing.summary}`}
          footer={
            <>
              {syncthing.url && (
                <a
                  {...privacy.linkProps(syncthing.url)}
                  title={privacy.redactUrl(syncthing.url)}
                  className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
                >
                  Open Syncthing <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {onRunDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    setSyncthingOpen(false);
                    onRunDiagnostics('syncthing-edge');
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Run Sync Doctor
                </button>
              )}
              {onConfigureSecret && (
                <button
                  type="button"
                  onClick={() => {
                    setSyncthingOpen(false);
                    onConfigureSecret('syncthing');
                  }}
                  className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" /> API Key
                </button>
              )}
            </>
          }
        >
          {syncthing.edgeSyncTarget && (
            <div className="liquid-glass-subtle rounded-2xl p-3 flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium ink-1">
                <Smartphone className="w-4 h-4 ink-2" />
                Edge Sync Agent ({privacy.redactText(syncthing.edgeSyncTarget)})
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  syncthing.edgeSyncRunning ? 'pill-ok' : 'pill-err'
                }`}
              >
                {syncthing.edgeSyncRunning ? 'Running' : 'Stopped'}
              </span>
            </div>
          )}

          {syncthing.folders.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">
                Synced Folders ({syncthing.folders.length})
              </h4>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
                {syncthing.folders.map((folder) => (
                  <div key={folder.id} className="px-4 py-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold ink-1 truncate">
                        {privacy.redactText(folder.label)}
                      </span>
                      <span className="font-mono ink-2 tabular-nums shrink-0">
                        {folder.completionPercent}% · {folder.state}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className={`h-full rounded-full ${
                          folder.completionPercent >= 100 ? 'bg-emerald-400' : 'bg-sky-400'
                        }`}
                        style={{ width: `${Math.min(100, folder.completionPercent)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] ink-3">
                      <span className="truncate">
                        {folder.path ? privacy.redactPath(folder.path) : folder.id}
                      </span>
                      <span className="shrink-0">
                        {folder.localFiles !== undefined
                          ? `${folder.localFiles}/${folder.globalFiles ?? folder.localFiles} files`
                          : ''}
                        {folder.needItems ? ` · ${folder.needItems} out of sync` : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {syncthing.devices.length > 0 && (
            <section className="space-y-2">
              <h4 className="text-xs font-medium ink-3">
                Connected Devices ({syncthing.connectedDevices}/{syncthing.totalDevices})
              </h4>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden text-xs">
                {syncthing.devices.map((dev) => (
                  <div key={dev.deviceId} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      {dev.connected ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold ink-1 truncate">{privacy.redactText(dev.name)}</div>
                        <div className="font-mono text-[11px] ink-3 truncate">
                          {dev.address ? privacy.redactText(dev.address) : dev.deviceId}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                        dev.connected ? 'pill-ok' : 'pill-warn'
                      }`}
                    >
                      {dev.paused ? 'Paused' : dev.connected ? 'Connected' : 'Disconnected'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </DetailSideCard>
      )}
    </>
  );
};
