import React from 'react';
import { HelpCircle, Shield, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import type {
  TailmeshPeer,
  TailmeshReachabilityCell,
  TailmeshSnapshot,
} from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';

interface TailmeshMatrixProps {
  snapshot: TailmeshSnapshot;
  selectedCellKey: string | null;
  onSelectCell: (cell: TailmeshReachabilityCell, srcPeer: TailmeshPeer, dstPeer: TailmeshPeer) => void;
}

export const TailmeshMatrix: React.FC<TailmeshMatrixProps> = ({
  snapshot,
  selectedCellKey,
  onSelectCell,
}) => {
  const privacy = usePrivacy();
  const peerById = new Map(snapshot.peers.map((p) => [p.id, p]));
  const { peerIds, cells } = snapshot.reachabilityMatrix;

  if (peerIds.length === 0) {
    return (
      <div className="liquid-glass-subtle rounded-2xl p-8 text-center text-xs ink-3">
        No peers available to build reachability matrix.
      </div>
    );
  }

  return (
    <div className="liquid-glass-subtle rounded-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5 text-[11px] ink-3">
        <span>
          Source (row) → Destination (column) · What your ACLs and grants permit, not observed traffic. Shield icons
          mark isolation probes that actually ran. Click a cell for matching rules and evidence.
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <span className="pill-ok rounded-full border px-2 py-0.5 text-[10px]">Full *:*</span>
          <span className="badge-sky rounded-full border px-2 py-0.5 text-[10px]">Scoped Ports</span>
          <span className="pill-err rounded-full border px-2 py-0.5 text-[10px]">Denied by policy</span>
          <span className="surface-chip rounded-full px-2 py-0.5 text-[10px]">Unverified (no policy)</span>
          <span className="surface-chip rounded-full px-2 py-0.5 text-[10px]">? Conditional (posture / inferred role)</span>
          <span className="surface-chip inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px]">
            <ShieldCheck className="w-3 h-3 text-emerald-300" aria-hidden="true" />
            Probe matched expectation
          </span>
          <span className="surface-chip inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px]">
            <ShieldAlert className="w-3 h-3 text-rose-300" aria-hidden="true" />
            Probe contradicts expectation
          </span>
        </div>
      </div>

      <div className="overflow-x-auto scroll-pane">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--surface-border)] bg-[var(--surface-panel-header)]">
              <th className="sticky left-0 z-20 bg-[var(--surface-chrome)] backdrop-blur-md px-3.5 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider ink-3 border-r border-[var(--surface-border)]">
                Source \ Dest
              </th>
              {peerIds.map((dstId) => {
                const p = peerById.get(dstId);
                return (
                  <th
                    key={`col-${dstId}`}
                    className="px-3 py-2.5 font-semibold ink-1 whitespace-nowrap"
                  >
                    <div>{p ? privacy.redactHostName(p.nodeId || p.id, p.hostName) : dstId}</div>
                    {p && (
                      <div className="font-mono text-[10px] font-normal ink-3">
                        {privacy.redactIp(p.tailscaleIp)}
                      </div>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--surface-border)]">
            {peerIds.map((srcId, rIdx) => {
              const srcPeer = peerById.get(srcId);
              if (!srcPeer) return null;
              return (
                <tr key={`row-${srcId}`} className="hover:bg-white/[0.015]">
                  <th className="sticky left-0 z-10 bg-[var(--surface-chrome)] backdrop-blur-md px-3.5 py-2.5 font-semibold ink-1 whitespace-nowrap border-r border-[var(--surface-border)]">
                    <div>{privacy.redactHostName(srcPeer.nodeId || srcPeer.id, srcPeer.hostName)}</div>
                    <div className="font-mono text-[10px] font-normal ink-3">
                      {srcPeer.tags.length > 0 ? srcPeer.tags.join(', ') : privacy.redactIp(srcPeer.tailscaleIp)}
                    </div>
                  </th>
                  {peerIds.map((dstId, cIdx) => {
                    const dstPeer = peerById.get(dstId);
                    const cell = cells[rIdx]?.[cIdx];
                    if (!dstPeer || !cell) return <td key={`${srcId}-${dstId}`} />;

                    const key = `${srcId}->${dstId}`;
                    const selected = selectedCellKey === key;

                    if (cell.access === 'self') {
                      return (
                        <td key={key} className="px-3 py-2.5 text-center font-mono text-[11px] ink-3">
                          —
                        </td>
                      );
                    }

                    const isoPass = cell.isolationChecks.some((c) => c.status === 'pass');
                    const isoFail = cell.isolationChecks.some((c) => c.status === 'fail');

                    const cellStyle =
                      cell.access === 'full'
                        ? 'pill-ok'
                        : cell.access === 'scoped'
                          ? 'badge-sky'
                          : cell.access === 'denied'
                            ? 'pill-err'
                            : 'surface-chip ink-3';

                    const shownPorts = cell.ports.slice(0, 4);
                    const hiddenPortCount = cell.ports.length - shownPorts.length;
                    // Name lists the same ports, in the same order, as the visible chips (WCAG 2.5.3).
                    const accessText =
                      cell.access === 'full'
                        ? 'full access'
                        : cell.access === 'scoped'
                          ? `${cell.ports.length} port${cell.ports.length === 1 ? '' : 's'} ${shownPorts.join(', ')}${
                              hiddenPortCount > 0 ? `, +${hiddenPortCount} more` : ''
                            } allowed`
                          : cell.access === 'denied'
                            ? 'denied by policy'
                            : 'unverified, no policy loaded';
                    const isoText = isoFail ? ', isolation check failed' : isoPass ? ', isolation probe verified' : '';
                    const srcLabel = privacy.redactHostName(srcPeer.nodeId || srcPeer.id, srcPeer.hostName);
                    const dstLabel = privacy.redactHostName(dstPeer.nodeId || dstPeer.id, dstPeer.hostName);

                    return (
                      <td key={key} className="p-2">
                        <button
                          type="button"
                          aria-pressed={selected}
                          aria-label={`${srcLabel} to ${dstLabel}: ${accessText}${cell.conditional ? ', conditional' : ''}${isoText}`}
                          onClick={() => onSelectCell(cell, srcPeer, dstPeer)}
                          className={`w-full rounded-xl border px-2.5 py-1.5 text-left transition cursor-pointer ${cellStyle} ${
                            selected ? 'ring-1 ring-white/60' : 'hover:brightness-110'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold">
                              {cell.access === 'full' ? (
                                <>
                                  <Shield className="w-3 h-3 shrink-0" />
                                  *:*
                                </>
                              ) : cell.access === 'scoped' ? (
                                <>
                                  <Shield className="w-3 h-3 shrink-0" />
                                  {cell.ports.length} port{cell.ports.length === 1 ? '' : 's'}
                                </>
                              ) : cell.access === 'denied' ? (
                                <>
                                  <ShieldOff className="w-3 h-3 shrink-0" />
                                  Denied
                                </>
                              ) : (
                                <>
                                  <HelpCircle className="w-3 h-3 shrink-0" />
                                  Unverified
                                </>
                              )}
                              {cell.conditional && (
                                <span title={cell.conditions?.join('\n')} aria-hidden="true">
                                  ?
                                </span>
                              )}
                            </span>

                            {isoFail ? (
                              <span title="Isolation check failed" aria-hidden="true" className="shrink-0">
                                <ShieldAlert className="w-3 h-3 text-rose-300" />
                              </span>
                            ) : isoPass ? (
                              <span title="Isolation probe verified" aria-hidden="true" className="shrink-0">
                                <ShieldCheck className="w-3 h-3 text-emerald-300" />
                              </span>
                            ) : null}
                          </div>

                          {cell.access === 'scoped' && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {shownPorts.map((port) => (
                                <span
                                  key={port}
                                  className="rounded bg-black/25 px-1 py-0.2 font-mono text-[9.5px]"
                                >
                                  :{port}
                                </span>
                              ))}
                              {hiddenPortCount > 0 && (
                                <span className="font-mono text-[9.5px] opacity-80">
                                  +{hiddenPortCount}
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
