import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Tv,
} from 'lucide-react';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  DiagnosticCategory,
} from '../../../shared/types';
import { DetailSideCard } from './DetailSideCard';
import { usePrivacy } from '../utils/privacy';

interface MediaServiceWidgetsProps {
  immich?: AppInsight;
  jellyfin?: AppInsight;
  immichHealth?: AppHealthStatus;
  jellyfinHealth?: AppHealthStatus;
  immichApp?: AppConfig;
  jellyfinApp?: AppConfig;
  onConfigureSecret?: (insightType: 'immich' | 'jellyfin') => void;
  onRunDiagnostics?: (category: DiagnosticCategory | 'all') => void;
}

const statusDot = (status: AppInsight['status']) => {
  switch (status) {
    case 'ok': return 'bg-emerald-400';
    case 'degraded': return 'bg-amber-400';
    case 'auth-needed': return 'bg-rose-400';
    case 'offline': return 'bg-zinc-500';
  }
};

const statusLabel = (status: AppInsight['status']) => {
  switch (status) {
    case 'ok': return 'Online';
    case 'degraded': return 'Degraded';
    case 'auth-needed': return 'Auth Needed';
    case 'offline': return 'Offline';
  }
};

/**
 * Compact Immich & Jellyfin media service stat cards with full inspector side-cards.
 * Mirrors the DNS & Sync Engines widget pattern used by NetworkSyncWidgets.
 */
export const MediaServiceWidgets: React.FC<MediaServiceWidgetsProps> = ({
  immich,
  jellyfin,
  immichHealth,
  jellyfinHealth,
  immichApp,
  jellyfinApp,
  onConfigureSecret,
  onRunDiagnostics,
}) => {
  const privacy = usePrivacy();
  const [immichOpen, setImmichOpen] = useState(false);
  const [jellyfinOpen, setJellyfinOpen] = useState(false);

  if (!immich && !jellyfin) return null;

  return (
    <>
      <section className="@container space-y-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight ink-1">
            Media Services
          </h2>
          <span className="hidden sm:inline text-[11px] ink-3">
            Click either card for library stats & links
          </span>
        </div>

        <div className="grid grid-cols-1 @[47.5rem]:grid-cols-2 gap-4">
          {immich && immichApp && (
            <article
              onClick={() => setImmichOpen(true)}
              className="liquid-glass card-interactive rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="badge-peach flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border">
                    <Camera className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold ink-1 truncate">
                        Immich Photos
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          immich.status === 'ok'
                            ? 'pill-ok'
                            : immich.status === 'auth-needed'
                              ? 'pill-warn'
                              : immich.status === 'degraded'
                                ? 'pill-warn'
                                : 'pill-err'
                        }`}
                      >
                        {statusLabel(immich.status)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs ink-3">
                      {privacy.redactHostName(immichApp.serverId, immichApp.serverId)}
                      {immichApp.url ? ` · ${privacy.redactUrl(immichApp.url)}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {immich.status === 'auth-needed' && (
                    <span
                      title={immich.summary}
                      className="pill-warn inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                    >
                      <AlertTriangle className="w-3 h-3" /> API Key
                    </span>
                  )}
                  <ArrowUpRight className="w-4 h-4 ink-3" />
                </div>
              </div>

              {immich.status === 'auth-needed' ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl pill-warn border px-3 py-2 text-xs"
                >
                  <span>{privacy.redactText(immich.summary)}</span>
                  {onConfigureSecret && (
                    <button
                      type="button"
                      onClick={() => onConfigureSecret('immich')}
                      className="inline-flex items-center gap-1 rounded-full liquid-pill px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> Configure Credentials
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-3">
                  {immich.metrics.slice(0, 3).map((m) => (
                    <div key={m.label} className="min-w-0">
                      <span className="block truncate text-[11px] ink-3">{m.label}</span>
                      <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                        {privacy.redactText(m.value)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </article>
          )}

          {jellyfin && jellyfinApp && (
            <article
              onClick={() => setJellyfinOpen(true)}
              className="liquid-glass card-interactive rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="badge-lavender flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border">
                    <Tv className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold ink-1 truncate">
                        Jellyfin Media
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          jellyfin.status === 'ok'
                            ? 'pill-ok'
                            : jellyfin.status === 'auth-needed'
                              ? 'pill-warn'
                              : jellyfin.status === 'degraded'
                                ? 'pill-warn'
                                : 'pill-err'
                        }`}
                      >
                        {statusLabel(jellyfin.status)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs ink-3">
                      {privacy.redactHostName(jellyfinApp.serverId, jellyfinApp.serverId)}
                      {jellyfinApp.url ? ` · ${privacy.redactUrl(jellyfinApp.url)}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {jellyfin.status === 'auth-needed' && (
                    <span
                      title={jellyfin.summary}
                      className="pill-warn inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                    >
                      <AlertTriangle className="w-3 h-3" /> API Key
                    </span>
                  )}
                  <ArrowUpRight className="w-4 h-4 ink-3" />
                </div>
              </div>

              {jellyfin.status === 'auth-needed' ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl pill-warn border px-3 py-2 text-xs"
                >
                  <span>{privacy.redactText(jellyfin.summary)}</span>
                  {onConfigureSecret && (
                    <button
                      type="button"
                      onClick={() => onConfigureSecret('jellyfin')}
                      className="inline-flex items-center gap-1 rounded-full liquid-pill px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> Configure Credentials
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-3">
                  {jellyfin.metrics.slice(0, 3).map((m) => (
                    <div key={m.label} className="min-w-0">
                      <span className="block truncate text-[11px] ink-3">{m.label}</span>
                      <span className="block truncate font-mono text-[13px] sm:text-sm font-semibold ink-1 tabular-nums">
                        {privacy.redactText(m.value)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </article>
          )}
        </div>
      </section>

      {/* Immich Detail Drawer */}
      {immich && immichApp && (
        <DetailSideCard
          open={immichOpen}
          onClose={() => setImmichOpen(false)}
          title="Immich Photo Library"
          subtitle={`${privacy.redactHostName(immichApp.serverId, immichApp.serverId)} · ${immich.summary}`}
          footer={
            <>
              <a
                {...privacy.linkProps(immichApp.url)}
                title={privacy.redactUrl(immichApp.url)}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
              >
                Open Immich <ExternalLink className="w-3.5 h-3.5" />
              </a>
              {immichApp.altUrl && (
                <a
                  {...privacy.linkProps(immichApp.altUrl)}
                  title={privacy.redactUrl(immichApp.altUrl)}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1"
                >
                  Open LAN <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {onRunDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    setImmichOpen(false);
                    onRunDiagnostics('host-health');
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Run Host Doctor
                </button>
              )}
              {onConfigureSecret && (
                <button
                  type="button"
                  onClick={() => {
                    setImmichOpen(false);
                    onConfigureSecret('immich');
                  }}
                  className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" /> API Key
                </button>
              )}
            </>
          }
        >
          {immich.metrics.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5">
              {immich.metrics.map((m) => (
                <div key={m.label} className="surface-chip rounded-xl p-3">
                  <span className="text-[11px] uppercase tracking-wider ink-3 block">
                    {m.label}
                  </span>
                  <span className="font-mono text-sm font-semibold ink-1 mt-0.5 block">
                    {privacy.redactText(m.value)}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="surface-chip rounded-xl p-3.5 space-y-2">
            <div className="flex justify-between gap-2">
              <span className="ink-3">Status</span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${immich.status === 'ok' ? 'pill-ok' : 'pill-warn'}`}
              >
                <span className={`h-2 w-2 rounded-full ${statusDot(immich.status)}`} />
                {statusLabel(immich.status)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="ink-3">Reason</span>
              <span className="font-mono ink-1 text-right">{privacy.redactText(immich.summary)}</span>
            </div>
            <div className="space-y-1 pt-1 border-t border-white/[0.07]">
              <span className="ink-3 block">Endpoint URL</span>
              <p className="break-all font-mono ink-1">{privacy.redactUrl(immichApp.url)}</p>
            </div>
          </div>

          {immichHealth && (
            <div className="surface-chip rounded-xl p-3.5 space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="ink-3">Host Online</span>
                <span className={`font-mono ink-1 ${immichHealth.reachable ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {immichHealth.reachable ? 'Yes' : 'No'}
                </span>
              </div>
              {immichHealth.latencyMs !== undefined && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Probe Latency</span>
                  <span className="font-mono ink-1">{immichHealth.latencyMs}ms</span>
                </div>
              )}
              {immichHealth.probeSource && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Probe Source</span>
                  <span className="font-mono ink-1 text-right">
                    {immichHealth.probeSource}
                  </span>
                </div>
              )}
            </div>
          )}
        </DetailSideCard>
      )}

      {/* Jellyfin Detail Drawer */}
      {jellyfin && jellyfinApp && (
        <DetailSideCard
          open={jellyfinOpen}
          onClose={() => setJellyfinOpen(false)}
          title="Jellyfin Media Server"
          subtitle={`${privacy.redactHostName(jellyfinApp.serverId, jellyfinApp.serverId)} · ${jellyfin.summary}`}
          footer={
            <>
              <a
                {...privacy.linkProps(jellyfinApp.url)}
                title={privacy.redactUrl(jellyfinApp.url)}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
              >
                Open Jellyfin <ExternalLink className="w-3.5 h-3.5" />
              </a>
              {jellyfinApp.altUrl && (
                <a
                  {...privacy.linkProps(jellyfinApp.altUrl)}
                  title={privacy.redactUrl(jellyfinApp.altUrl)}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1"
                >
                  Open LAN <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {onRunDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    setJellyfinOpen(false);
                    onRunDiagnostics('host-health');
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Run Host Doctor
                </button>
              )}
              {onConfigureSecret && (
                <button
                  type="button"
                  onClick={() => {
                    setJellyfinOpen(false);
                    onConfigureSecret('jellyfin');
                  }}
                  className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" /> API Key
                </button>
              )}
            </>
          }
        >
          {jellyfin.metrics.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5">
              {jellyfin.metrics.map((m) => (
                <div key={m.label} className="surface-chip rounded-xl p-3">
                  <span className="text-[11px] uppercase tracking-wider ink-3 block">
                    {m.label}
                  </span>
                  <span className="font-mono text-sm font-semibold ink-1 mt-0.5 block">
                    {privacy.redactText(m.value)}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="surface-chip rounded-xl p-3.5 space-y-2">
            <div className="flex justify-between gap-2">
              <span className="ink-3">Status</span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${jellyfin.status === 'ok' ? 'pill-ok' : 'pill-warn'}`}
              >
                <span className={`h-2 w-2 rounded-full ${statusDot(jellyfin.status)}`} />
                {statusLabel(jellyfin.status)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="ink-3">Reason</span>
              <span className="font-mono ink-1 text-right">{privacy.redactText(jellyfin.summary)}</span>
            </div>
            <div className="space-y-1 pt-1 border-t border-white/[0.07]">
              <span className="ink-3 block">Endpoint URL</span>
              <p className="break-all font-mono ink-1">{privacy.redactUrl(jellyfinApp.url)}</p>
            </div>
          </div>

          {jellyfinHealth && (
            <div className="surface-chip rounded-xl p-3.5 space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="ink-3">Host Online</span>
                <span className={`font-mono ink-1 ${jellyfinHealth.reachable ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {jellyfinHealth.reachable ? 'Yes' : 'No'}
                </span>
              </div>
              {jellyfinHealth.latencyMs !== undefined && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Probe Latency</span>
                  <span className="font-mono ink-1">{jellyfinHealth.latencyMs}ms</span>
                </div>
              )}
              {jellyfinHealth.probeSource && (
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Probe Source</span>
                  <span className="font-mono ink-1 text-right">
                    {jellyfinHealth.probeSource}
                  </span>
                </div>
              )}
            </div>
          )}
        </DetailSideCard>
      )}
    </>
  );
};
