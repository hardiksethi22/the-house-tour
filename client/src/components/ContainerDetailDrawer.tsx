import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  Copy,
  ExternalLink,
  ScrollText,
  ShieldAlert,
} from 'lucide-react';
import type { AppConfig, ContainerInfo } from '../../../shared/types';
import { DetailSideCard } from './DetailSideCard';
import { formatImageUpdateLabel, formatMemoryMb } from '../utils/format';
import { formatPercent } from '../utils/hostMetrics';
import { usePrivacy } from '../utils/privacy';

const KNOWN_RESTART_POLICY_LITERALS = new Set(['no', 'always', 'unless-stopped']);

function isRestartPolicyLiteral(value?: string): boolean {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return KNOWN_RESTART_POLICY_LITERALS.has(lower) || lower.startsWith('on-failure');
}

/**
 * Resolves the effective Docker network mode from `ContainerInfo.networkMode`,
 * legacy `restartPolicy` values populated by older snapshots, or attached networks.
 */
export function resolveContainerNetworkMode(
  container: Pick<ContainerInfo, 'networkMode' | 'restartPolicy' | 'networks'>,
): string {
  const explicit = container.networkMode?.trim();
  if (explicit) return explicit;
  const raw = container.restartPolicy?.trim();
  if (raw && !isRestartPolicyLiteral(raw)) {
    return raw;
  }
  return container.networks.length > 0 ? container.networks.join(', ') : 'default';
}

export interface ContainerDetailDrawerProps {
  open: boolean;
  container: ContainerInfo | null | undefined;
  linkedApp?: AppConfig;
  readOnly?: boolean;
  onClose: () => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onCopyPullCmd: (container: ContainerInfo) => void | Promise<void>;
}

/**
 * Shared slide-over inspector for Docker container runtime, updates, networks, ports, and mounts.
 */
export const ContainerDetailDrawer: React.FC<ContainerDetailDrawerProps> = ({
  open,
  container,
  linkedApp,
  readOnly: _readOnly = false,
  onClose,
  onOpenLogs,
  onCopyPullCmd,
}) => {
  const privacy = usePrivacy();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [container?.id, open]);

  if (!container) {
    return (
      <DetailSideCard open={false} onClose={onClose} title="">
        {null}
      </DetailSideCard>
    );
  }

  const running = container.state === 'running';
  const networkMode = resolveContainerNetworkMode(container);
  const upd = container.imageUpdate;
  const hasUpdate = upd?.status === 'update-available';

  const stateDotClass = running
    ? 'bg-emerald-400'
    : container.state === 'restarting' || container.state === 'paused'
      ? 'bg-amber-400'
      : 'bg-rose-400';

  const healthBadgeClass =
    container.health === 'healthy'
      ? 'pill-ok'
      : container.health === 'unhealthy'
        ? 'pill-err'
        : 'pill-warn';

  const handleCopyPull = async () => {
    await onCopyPullCmd(container);
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1500);
  };

  return (
    <DetailSideCard
      open={open}
      onClose={onClose}
      title={privacy.redactText(container.name)}
      subtitle={`${privacy.redactHostName(container.serverId, container.serverId)} · ${
        container.project || 'standalone'
      }`}
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenLogs(container.serverId, container.name);
            }}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
          >
            <ScrollText className="w-3.5 h-3.5" /> Stream Logs
          </button>
          <button
            type="button"
            onClick={() => void handleCopyPull()}
            className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied Pull
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" /> Copy Pull
              </>
            )}
          </button>
          {linkedApp && (
            <a
              {...privacy.linkProps(linkedApp.url)}
              title={privacy.enabled ? privacy.redactUrl(linkedApp.url) : linkedApp.url}
              className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1"
            >
              Open App <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </>
      }
    >
      <div className="space-y-3 text-xs">
        {(container.privileged === true || container.health !== 'none' || hasUpdate) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {container.health !== 'none' && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${healthBadgeClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${stateDotClass}`} />
                {container.health}
              </span>
            )}
            {container.privileged === true && (
              <span className="pill-err inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium">
                <ShieldAlert className="w-3 h-3" /> Privileged
              </span>
            )}
            {hasUpdate && upd && (
              <span className="pill-warn inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium font-mono">
                <ArrowUpCircle className="w-3 h-3" />
                {formatImageUpdateLabel(upd)}
              </span>
            )}
          </div>
        )}

        <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Runtime Status</span>
            <span className="inline-flex items-center gap-1.5 font-mono font-medium ink-1 text-right">
              <span className={`h-2 w-2 shrink-0 rounded-full ${stateDotClass}`} />
              {container.status || container.state}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">CPU / Memory</span>
            <span className="font-mono font-medium ink-1 text-right tabular-nums">
              {formatPercent(container.cpuPercent)} ·{' '}
              {formatMemoryMb(container.memoryUsedMb)}
              {container.memoryLimitMb ? ` / ${formatMemoryMb(container.memoryLimitMb)}` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Network Mode</span>
            <span className="font-mono font-medium ink-1 text-right">
              {privacy.redactText(networkMode)}
            </span>
          </div>
          {linkedApp && (
            <div className="flex items-center justify-between gap-2 px-4 py-2.5">
              <span className="ink-3">Linked Service</span>
              <span className="font-medium ink-1 text-right truncate max-w-[220px]">
                {privacy.redactText(linkedApp.name)}
              </span>
            </div>
          )}
          <div className="px-4 py-2.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="ink-3">Image</span>
              {upd?.status === 'up-to-date' && (
                <span className="font-mono text-[11px] ink-3">
                  up to date{upd.currentTag ? ` · :${upd.currentTag}` : ''}
                </span>
              )}
              {hasUpdate && upd && (
                <span className="font-mono text-[11px] text-amber-400">
                  {upd.source} · {formatImageUpdateLabel(upd)}
                </span>
              )}
            </div>
            <p className="break-all font-mono ink-1">{privacy.redactText(container.image)}</p>
          </div>
        </div>

        {container.networks.length > 0 && (
          <div className="liquid-glass-subtle rounded-2xl p-3.5 space-y-2">
            <span className="text-[11px] uppercase tracking-wider ink-3 block">
              Networks ({container.networks.length})
            </span>
            <div className="flex flex-wrap gap-1.5">
              {container.networks.map((net) => (
                <span key={net} className="surface-chip rounded-md px-2 py-0.5 font-mono ink-1">
                  {privacy.redactText(net)}
                </span>
              ))}
            </div>
          </div>
        )}

        {container.ports.length > 0 && (
          <div className="liquid-glass-subtle rounded-2xl p-3.5 space-y-2">
            <span className="text-[11px] uppercase tracking-wider ink-3 block">
              Ports ({container.ports.length})
            </span>
            <div className="flex flex-wrap gap-1.5">
              {container.ports.map((p) => (
                <span key={p} className="surface-chip rounded-md px-2 py-0.5 font-mono ink-1 tabular-nums">
                  {p}
                </span>
              ))}
            </div>
          </div>
        )}

        {container.mounts.length > 0 && (
          <div className="liquid-glass-subtle rounded-2xl p-3.5 space-y-2">
            <span className="text-[11px] uppercase tracking-wider ink-3 block">
              Volume Mounts ({container.mounts.length})
            </span>
            <div className="space-y-1 font-mono text-[11px] ink-2">
              {container.mounts.map((m) => (
                <p key={m} className="break-all" title={privacy.redactPath(m)}>
                  {privacy.redactPath(m)}
                </p>
              ))}
            </div>
          </div>
        )}
      </div>
    </DetailSideCard>
  );
};
