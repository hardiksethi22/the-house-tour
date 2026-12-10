import React, { useMemo, useState } from 'react';
import { Activity, ArrowUpDown, Check, Copy, RefreshCw } from 'lucide-react';
import type { TailmeshPeer } from '../../../../shared/types';
import { copyToClipboard } from '../../utils/clipboard';
import { usePrivacy } from '../../utils/privacy';

interface TailmeshPeersTableProps {
  peers: TailmeshPeer[];
  pingingIps: Set<string>;
  selectedPeerId: string | null;
  onSelectPeer: (peer: TailmeshPeer) => void;
  onPingPeer: (peer: TailmeshPeer) => void;
}

type SortField = 'name' | 'ip' | 'connection' | 'latency' | 'traffic';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const TailmeshPeersTable: React.FC<TailmeshPeersTableProps> = ({
  peers,
  pingingIps,
  selectedPeerId,
  onSelectPeer,
  onPingPeer,
}) => {
  const privacy = usePrivacy();
  const [sortBy, setSortBy] = useState<SortField>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);

  const handleCopyIp = async (ip: string) => {
    const shown = privacy.redactIp(ip);
    const ok = await copyToClipboard(shown, { toastLabel: `Copied ${shown}` });
    if (ok) {
      setCopiedIp(ip);
      setTimeout(() => setCopiedIp((cur) => (cur === ip ? null : cur)), 1400);
    }
  };

  const toggleSort = (field: SortField) => {
    if (sortBy === field) setSortAsc((a) => !a);
    else {
      setSortBy(field);
      setSortAsc(true);
    }
  };

  const sortedPeers = useMemo(() => {
    const dir = sortAsc ? 1 : -1;
    return [...peers].sort((a, b) => {
      switch (sortBy) {
        case 'ip':
          return a.tailscaleIp.localeCompare(b.tailscaleIp) * dir;
        case 'connection':
          return a.connectionType.localeCompare(b.connectionType) * dir;
        case 'latency':
          return ((a.latencyMs ?? 9999) - (b.latencyMs ?? 9999)) * dir;
        case 'traffic':
          return (((a.rxBytes ?? 0) + (a.txBytes ?? 0)) - ((b.rxBytes ?? 0) + (b.txBytes ?? 0))) * dir;
        case 'name':
        default:
          return a.hostName.localeCompare(b.hostName) * dir;
      }
    });
  }, [peers, sortBy, sortAsc]);

  return (
    <div className="liquid-glass-subtle rounded-2xl overflow-hidden">
      {/* Mobile Stacked Peer Cards */}
      <div className="md:hidden divide-y divide-white/[0.06]">
        {sortedPeers.map((peer) => {
          const pinging = pingingIps.has(peer.tailscaleIp);
          const selected = selectedPeerId === peer.id;
          const displayIp = privacy.redactIp(peer.tailscaleIp);
          const transportLabel = !peer.online
            ? 'offline'
            : peer.connectionType === 'derp'
              ? `DERP:${privacy.redactRelay(peer.relay || 'rel')}`
              : peer.connectionType;

          return (
            <div
              key={`mob-${peer.id}`}
              onClick={() => onSelectPeer(peer)}
              className={`p-3.5 space-y-2.5 cursor-pointer transition ${
                selected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.025]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      peer.online ? 'bg-emerald-400' : 'bg-zinc-600'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold ink-1">
                        {privacy.redactHostName(peer.nodeId || peer.id, peer.hostName)}
                      </span>
                      {peer.connectionType === 'self' && (
                        <span className="badge-mint rounded-full border px-1.5 py-0 font-mono text-[9.5px] shrink-0">
                          self
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[10.5px] ink-3">
                      {peer.os} · {privacy.redactText(peer.dnsName)}
                    </div>
                  </div>
                </div>

                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] shrink-0 ${
                    !peer.online
                      ? 'surface-chip ink-3'
                      : peer.connectionType === 'derp'
                        ? 'pill-warn'
                        : peer.connectionType === 'direct'
                          ? 'pill-ok'
                          : 'badge-sky'
                  }`}
                >
                  {transportLabel}
                  {peer.latencyMs !== undefined && ` · ${peer.latencyMs}ms`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyIp(peer.tailscaleIp);
                  }}
                  className="surface-chip inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-mono text-[11px] ink-1 cursor-pointer"
                  title="Copy Tailscale IP"
                >
                  <span>{displayIp}</span>
                  {copiedIp === peer.tailscaleIp ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3 ink-3" />
                  )}
                </button>

                <span className="font-mono text-[10.5px] ink-3 tabular-nums">
                  {formatBytes(peer.rxBytes)} / {formatBytes(peer.txBytes)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  {peer.tags.map((t) => (
                    <span key={t} className="badge-lavender rounded border px-1.5 py-0.5 font-mono text-[10px]">
                      {t}
                    </span>
                  ))}
                  {peer.approvedRoutes.map((r) => (
                    <span key={r} className="badge-peach rounded border px-1.5 py-0.5 font-mono text-[10px]">
                      {privacy.redactText(r)}
                    </span>
                  ))}
                  {peer.tags.length === 0 && peer.approvedRoutes.length === 0 && (
                    <span className="surface-chip rounded-full border border-white/[0.08] px-2 py-0.5 font-mono text-[10px] ink-3">
                      member
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={pinging || !peer.tailscaleIp || !peer.online || peer.connectionType === 'self'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPingPeer(peer);
                  }}
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-45 shrink-0"
                >
                  {pinging ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <Activity className="w-3 h-3 text-emerald-400" />
                  )}
                  Ping
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.08] bg-white/[0.02] text-[10.5px] uppercase tracking-wider ink-3">
              <th className="px-3.5 py-2.5">
                <button type="button" onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 cursor-pointer hover:ink-1">
                  Peer <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="px-3 py-2.5">
                <button type="button" onClick={() => toggleSort('ip')} className="inline-flex items-center gap-1 cursor-pointer hover:ink-1">
                  Tailscale IP <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="px-3 py-2.5">Tags & Routes</th>
              <th className="px-3 py-2.5">
                <button type="button" onClick={() => toggleSort('connection')} className="inline-flex items-center gap-1 cursor-pointer hover:ink-1">
                  Transport <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="px-3 py-2.5">
                <button type="button" onClick={() => toggleSort('latency')} className="inline-flex items-center gap-1 cursor-pointer hover:ink-1">
                  RTT <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="px-3 py-2.5">
                <button type="button" onClick={() => toggleSort('traffic')} className="inline-flex items-center gap-1 cursor-pointer hover:ink-1">
                  RX / TX <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">Probe</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {sortedPeers.map((peer) => {
              const pinging = pingingIps.has(peer.tailscaleIp);
              const selected = selectedPeerId === peer.id;
              return (
                <tr
                  key={peer.id}
                  onClick={() => onSelectPeer(peer)}
                  className={`cursor-pointer transition ${
                    selected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.025]'
                  }`}
                >
                  <td className="px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          peer.online ? 'bg-emerald-400' : 'bg-zinc-600'
                        }`}
                      />
                      <div>
                        <div className="font-semibold ink-1">
                          {privacy.redactHostName(peer.nodeId || peer.id, peer.hostName)}
                        </div>
                        <div className="font-mono text-[10.5px] ink-3">
                          {peer.os} · {privacy.redactText(peer.dnsName)}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-mono ink-1">
                    {privacy.redactIp(peer.tailscaleIp)}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {peer.tags.map((t) => (
                        <span key={t} className="badge-lavender rounded border px-1.5 py-0.5 font-mono text-[10px]">
                          {t}
                        </span>
                      ))}
                      {peer.approvedRoutes.map((r) => (
                        <span key={r} className="badge-peach rounded border px-1.5 py-0.5 font-mono text-[10px]">
                          {privacy.redactText(r)}
                        </span>
                      ))}
                      {peer.tags.length === 0 && peer.approvedRoutes.length === 0 && (
                        <span className="surface-chip rounded-full border border-white/[0.08] px-2 py-0.5 font-mono text-[10px] ink-3">
                          member
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] ${
                        !peer.online
                          ? 'surface-chip ink-3'
                          : peer.connectionType === 'derp'
                            ? 'pill-warn'
                            : peer.connectionType === 'direct'
                              ? 'pill-ok'
                              : 'badge-sky'
                      }`}
                    >
                      {peer.connectionType === 'derp'
                        ? `DERP:${privacy.redactRelay(peer.relay || 'rel')}`
                        : peer.connectionType}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono ink-1 tabular-nums">
                    {peer.latencyMs !== undefined ? `${peer.latencyMs}ms` : '—'}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] ink-2 tabular-nums">
                    {formatBytes(peer.rxBytes)} / {formatBytes(peer.txBytes)}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={pinging || !peer.tailscaleIp}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPingPeer(peer);
                      }}
                      className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {pinging ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <Activity className="w-3 h-3 text-emerald-400" />
                      )}
                      Ping
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
