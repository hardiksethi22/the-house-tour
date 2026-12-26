import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Clock,
  Copy,
  FileCode2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import {
  CRON_PRESETS,
  describeCronSchedule,
  getScheduleHoursUtc,
  isValidCronSchedule,
} from '../../../../shared/jobs';
import type {
  CreateJobRequest,
  JobAction,
  JobKind,
  JobLogsResponse,
  JobScriptResponse,
  JobsSnapshot,
  ManagedJob,
  SanitizedServerConfig,
  UpdateJobRequest,
} from '../../../../shared/types';
import { DonutRing } from '../ChartPrimitives';
import { DetailSideCard } from '../DetailSideCard';
import { GlassSelect } from '../GlassSelect';
import { buildPinHeaders, clearStoredPin } from '../PinPromptModal';
import { copyToClipboard } from '../../utils/clipboard';
import { formatRelativeTimestamp } from '../../utils/health';
import { usePrivacy } from '../../utils/privacy';
import { buildStaticDemoJobLogs, buildStaticDemoJobScript, buildStaticDemoJobsSnapshot } from '../../utils/staticDemo';
import { STATIC_DEMO_CONFIG } from '../../utils/staticDemo';

interface JobsViewProps {
  servers: SanitizedServerConfig[];
  initialHostFilter?: string | null;
  demoMode: boolean;
  staticMode: boolean;
  readOnly?: boolean;
  pinRequired?: boolean;
  onRequestPin?: (reason?: string) => Promise<string | null>;
}

const HOST_COLORS = ['#6ba8f5', '#7ac4a5', '#dda171', '#b49df0', '#e88da3'];

function formatCountdown(iso?: string): string | null {
  if (!iso) return null;
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return null;
  const diffSec = Math.round((target - Date.now()) / 1000);
  if (diffSec <= 0) return 'due';
  if (diffSec < 60) return `in ${diffSec}s`;
  const min = Math.round(diffSec / 60);
  if (min < 60) return `in ${min}m`;
  const hrs = Math.floor(min / 60);
  if (hrs < 48) return `in ${hrs}h`;
  return `in ${Math.round(hrs / 24)}d`;
}

function statusPill(status: ManagedJob['status']): { label: string; className: string; dot: string } {
  switch (status) {
    case 'running':
      return { label: 'Running', className: 'badge-sky border', dot: 'bg-sky-400 animate-pulse' };
    case 'failed':
      return { label: 'Failed', className: 'pill-err border', dot: 'bg-rose-400' };
    case 'disabled':
      return { label: 'Paused', className: 'surface-chip ink-3 border border-white/[0.08]', dot: 'bg-zinc-500' };
    case 'active':
      return { label: 'Active', className: 'pill-ok border', dot: 'bg-emerald-400' };
    default:
      return { label: 'Idle', className: 'surface-chip ink-2 border border-white/[0.08]', dot: 'bg-zinc-400' };
  }
}

type ScriptLang = 'bash' | 'python' | 'sh' | 'node';

const SCRIPT_TEMPLATES: Record<ScriptLang, string> = {
  bash: '#!/usr/bin/env bash\nset -euo pipefail\n\necho "[INFO] Starting job at $(date -u +%Y-%m-%dT%H:%M:%SZ)"\n# Your commands here\necho "[OK] Done"\n',
  sh: '#!/bin/sh\nset -eu\n\necho "[INFO] Starting job"\n# Your commands here\necho "[OK] Done"\n',
  python: '#!/usr/bin/env python3\nimport datetime\n\nprint(f"[INFO] Starting at {datetime.datetime.now(datetime.timezone.utc).isoformat()}")\n# Your logic here\nprint("[OK] Done")\n',
  node: '#!/usr/bin/env node\nconsole.log(`[INFO] Starting at ${new Date().toISOString()}`);\n// Your logic here\nconsole.log("[OK] Done");\n',
};

interface JobFormState {
  mode: 'create' | 'edit';
  serverId: string;
  cronId?: string;
  name: string;
  schedule: string;
  execMode: 'command' | 'script';
  command: string;
  scriptLanguage: ScriptLang;
  scriptContent: string;
  description: string;
  logFile: string;
  enabled: boolean;
}

export const JobsView: React.FC<JobsViewProps> = ({
  servers,
  initialHostFilter = null,
  demoMode,
  staticMode,
  readOnly = false,
  pinRequired: _pinRequired = false,
  onRequestPin,
}) => {
  const privacy = usePrivacy();
  const fetchWithPin = useCallback(
    async (input: string, init: RequestInit = {}, reason = 'Enter Terminal PIN for Jobs access.'): Promise<Response> => {
      const send = (pinOverride?: string) =>
        fetch(input, {
          ...init,
          headers: {
            ...(init.headers || {}),
            ...buildPinHeaders(pinOverride),
          },
        });
      let res = await send();
      if (res.status === 401 && onRequestPin) {
        const errBody = (await res.clone().json().catch(() => ({}))) as { error?: string };
        if (errBody.error?.toLowerCase().includes('pin')) {
          clearStoredPin();
          const nextPin = await onRequestPin(reason);
          if (nextPin) res = await send(nextPin);
        }
      }
      return res;
    },
    [onRequestPin],
  );
  const linuxServers = useMemo(
    () =>
      servers.filter(
        (s) =>
          s.sshEnabled &&
          (s.metricsMode === 'local-linux' || s.metricsMode === 'ssh-linux' || !s.metricsMode),
      ),
    [servers],
  );
  const hostColorMap = useMemo(() => {
    const map = new Map<string, string>();
    linuxServers.forEach((s, i) => map.set(s.id, HOST_COLORS[i % HOST_COLORS.length]));
    return map;
  }, [linuxServers]);

  const [snapshot, setSnapshot] = useState<JobsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [hostFilter, setHostFilter] = useState<string | null>(initialHostFilter);
  const [kindFilter, setKindFilter] = useState<'all' | JobKind>('all');
  const [showSystem, setShowSystem] = useState(false);
  const [selectedHour, setSelectedHour] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Slide-over logs viewer
  const [logJob, setLogJob] = useState<ManagedJob | null>(null);
  const [logData, setLogData] = useState<JobLogsResponse | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logFilter, setLogFilter] = useState('');
  const [logCopied, setLogCopied] = useState(false);

  // Slide-over create/edit drawer
  const [form, setForm] = useState<JobFormState | null>(null);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Slide-over script editor drawer
  const [scriptJob, setScriptJob] = useState<ManagedJob | null>(null);
  const [scriptMeta, setScriptMeta] = useState<JobScriptResponse | null>(null);
  const [scriptDraft, setScriptDraft] = useState('');
  const [scriptLoading, setScriptLoading] = useState(false);
  const [scriptSaving, setScriptSaving] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [demoScripts, setDemoScripts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialHostFilter !== undefined) {
      setHostFilter(initialHostFilter);
    }
  }, [initialHostFilter]);

  const showToast = useCallback((tone: 'ok' | 'err', text: string) => {
    setToast({ tone, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 3600);
  }, []);

  const fetchJobs = useCallback(
    async (silent = false) => {
      if (staticMode) {
        setSnapshot((prev) => prev ?? buildStaticDemoJobsSnapshot({ ...STATIC_DEMO_CONFIG, servers }));
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const qs = demoMode ? '?demo=1' : '';
        const res = await fetch(`/api/jobs${qs}`);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Jobs request failed (${res.status})`);
        }
        const data = (await res.json()) as JobsSnapshot;
        setSnapshot(data);
        setError(null);
      } catch (err) {
        if (!silent) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [demoMode, servers, staticMode],
  );

  useEffect(() => {
    void fetchJobs(false);
  }, [fetchJobs]);

  const fetchLogs = useCallback(
    async (job: ManagedJob) => {
      setLogLoading(true);
      try {
        if (staticMode) {
          setLogData(buildStaticDemoJobLogs(job.id, job.target, job.kind));
          return;
        }
        const params = new URLSearchParams({
          serverId: job.serverId,
          kind: job.kind,
          target: job.target,
          tail: '200',
        });
        if (demoMode) params.set('demo', '1');
        const res = await fetchWithPin(`/api/jobs/logs?${params.toString()}`, {}, `Enter PIN to read logs for ${job.name}.`);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Failed to load logs (${res.status})`);
        }
        setLogData((await res.json()) as JobLogsResponse);
      } catch (err) {
        setLogData({
          jobId: job.id,
          source: 'logfile',
          lines: [err instanceof Error ? err.message : String(err)],
        });
      } finally {
        setLogLoading(false);
      }
    },
    [demoMode, staticMode, fetchWithPin],
  );

  const openLogs = (job: ManagedJob) => {
    setLogJob(job);
    setLogFilter('');
    void fetchLogs(job);
  };

  const openScriptEditor = async (job: ManagedJob) => {
    if (!job.scriptPath) return;
    setScriptJob(job);
    setScriptError(null);
    setScriptLoading(true);
    try {
      const key = `${job.serverId}:${job.scriptPath}`;
      if (staticMode || demoMode) {
        const base = buildStaticDemoJobScript(job.serverId, job.scriptPath, job.id);
        const content = demoScripts[key] ?? base.content;
        setScriptMeta({ ...base, content });
        setScriptDraft(content);
        return;
      }
      const params = new URLSearchParams({
        serverId: job.serverId,
        path: job.scriptPath,
        jobId: job.id,
      });
      const res = await fetchWithPin(`/api/jobs/script?${params.toString()}`, {}, `Enter PIN to inspect script for ${job.name}.`);
      const body = (await res.json().catch(() => ({}))) as JobScriptResponse & { error?: string };
      if (!res.ok) throw new Error(body.error || `Failed to load script (${res.status})`);
      setScriptMeta(body);
      setScriptDraft(body.content);
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : String(err));
      setScriptMeta(null);
      setScriptDraft('');
    } finally {
      setScriptLoading(false);
    }
  };

  const saveScript = async () => {
    if (!scriptJob || !scriptMeta || readOnly || !scriptMeta.writable) return;
    if (!scriptDraft.trim()) {
      setScriptError('Script cannot be empty.');
      return;
    }
    setScriptSaving(true);
    setScriptError(null);
    try {
      const key = `${scriptJob.serverId}:${scriptMeta.path}`;
      if (staticMode || demoMode) {
        setDemoScripts((prev) => ({ ...prev, [key]: scriptDraft }));
        setScriptMeta({ ...scriptMeta, content: scriptDraft });
        showToast('ok', `Saved ${scriptMeta.path}`);
        return;
      }
      const res = await fetchWithPin(
        '/api/jobs/script',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serverId: scriptJob.serverId,
            path: scriptMeta.path,
            content: scriptDraft,
            language: scriptMeta.language,
          }),
        },
        `Enter PIN to save ${scriptMeta.path}.`,
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string; path?: string };
      if (!res.ok) throw new Error(body.error || `Save failed (${res.status})`);
      setScriptMeta({ ...scriptMeta, content: scriptDraft, exists: true });
      showToast('ok', `Saved ${body.path || scriptMeta.path}`);
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : String(err));
    } finally {
      setScriptSaving(false);
    }
  };

  const runAction = async (job: ManagedJob, action: JobAction) => {
    if (readOnly) return;
    setBusyJobId(job.id);
    setConfirmDeleteId(null);
    try {
      if (staticMode || demoMode) {
        setSnapshot((cur) => {
          if (!cur) return cur;
          if (action === 'delete') {
            return { ...cur, jobs: cur.jobs.filter((j) => j.id !== job.id) };
          }
          return {
            ...cur,
            jobs: cur.jobs.map((j) => {
              if (j.id !== job.id) return j;
              if (action === 'trigger') return { ...j, status: 'running', lastRunAt: new Date().toISOString() };
              if (action === 'stop') return { ...j, status: j.enabled ? 'active' : 'disabled' };
              if (action === 'enable') return { ...j, enabled: true, status: 'active' };
              if (action === 'disable') return { ...j, enabled: false, status: 'disabled' };
              return j;
            }),
          };
        });
        showToast('ok', `${action === 'trigger' ? 'Triggered' : action === 'stop' ? 'Stopped' : action === 'enable' ? 'Enabled' : action === 'disable' ? 'Paused' : 'Deleted'} ${job.name}`);
        if (logJob?.id === job.id && action === 'delete') setLogJob(null);
        return;
      }

      const res = await fetchWithPin(
        '/api/jobs/action',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serverId: job.serverId,
            kind: job.kind,
            target: job.target,
            action,
          }),
        },
        `Enter PIN to ${action} ${job.name}.`,
      );
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        snapshot?: JobsSnapshot;
      };
      if (!res.ok) throw new Error(body.error || `Action failed (${res.status})`);
      if (body.snapshot) setSnapshot(body.snapshot);
      else void fetchJobs(true);
      showToast('ok', body.message || `Done: ${action} ${job.name}`);
      if (logJob?.id === job.id && action === 'delete') setLogJob(null);
      if (logJob?.id === job.id && (action === 'trigger' || action === 'stop')) {
        window.setTimeout(() => void fetchLogs(job), 900);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const openCreateForm = () => {
    setFormError(null);
    setForm({
      mode: 'create',
      serverId: hostFilter || linuxServers[0]?.id || '',
      name: '',
      schedule: '0 3 * * *',
      execMode: 'command',
      command: '',
      scriptLanguage: 'bash',
      scriptContent: SCRIPT_TEMPLATES.bash,
      description: '',
      logFile: '',
      enabled: true,
    });
  };

  const openEditForm = (job: ManagedJob) => {
    setFormError(null);
    setForm({
      mode: 'edit',
      serverId: job.serverId,
      cronId: job.target,
      name: job.name,
      schedule: job.schedule,
      execMode: 'command',
      command: job.command
        .replace(/\s*>>?\s*(?:"[^"]+"|'[^']+'|\/[A-Za-z0-9._/$~-]+)(?:\s+2>&1)?\s*$/, '')
        .trim(),
      scriptLanguage: 'bash',
      scriptContent: SCRIPT_TEMPLATES.bash,
      description: job.description || '',
      logFile: job.logFile || '',
      enabled: job.enabled,
    });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || readOnly) return;
    if (!form.name.trim()) {
      setFormError('Enter a job name.');
      return;
    }
    if (!isValidCronSchedule(form.schedule)) {
      setFormError('Use a 5-field cron expression or @hourly/@daily/@weekly/@monthly/@reboot.');
      return;
    }
    const usingScript = form.mode === 'create' && form.execMode === 'script';
    if (usingScript ? !form.scriptContent.trim() : !form.command.trim()) {
      setFormError(usingScript ? 'Write the script content to run.' : 'Enter the command to execute.');
      return;
    }

    setFormSaving(true);
    setFormError(null);
    try {
      if (staticMode || demoMode) {
        const srv = linuxServers.find((s) => s.id === form.serverId) || servers[0];
        const target =
          form.cronId ||
          form.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') ||
          'custom-job';
        const ext = form.scriptLanguage === 'python' ? 'py' : form.scriptLanguage === 'node' ? 'mjs' : 'sh';
        const scriptPath = usingScript ? `$HOME/.local/state/house-tour-jobs/scripts/${target}.${ext}` : undefined;
        const command = usingScript ? `/usr/bin/env ${form.scriptLanguage === 'python' ? 'python3' : form.scriptLanguage} ${scriptPath}` : form.command.trim();
        if (scriptPath) {
          setDemoScripts((prev) => ({ ...prev, [`${form.serverId}:${scriptPath}`]: form.scriptContent }));
        }
        const nextJob: ManagedJob = {
          id: `${form.serverId}:cron:${target}`,
          serverId: form.serverId,
          serverName: srv?.name || form.serverId,
          name: form.name.trim(),
          kind: 'cron',
          scope: 'user',
          schedule: form.schedule.trim(),
          command,
          target,
          enabled: form.enabled,
          status: form.enabled ? 'active' : 'disabled',
          isSystem: false,
          managedByUi: true,
          logFile: form.logFile.trim() || undefined,
          scriptPath,
          description: form.description.trim() || undefined,
        };
        setSnapshot((cur) => {
          if (!cur) return cur;
          if (form.mode === 'create') return { ...cur, jobs: [nextJob, ...cur.jobs] };
          return {
            ...cur,
            jobs: cur.jobs.map((j) => (j.id === nextJob.id ? { ...j, ...nextJob } : j)),
          };
        });
        showToast('ok', form.mode === 'create' ? `Created ${nextJob.name}` : `Updated ${nextJob.name}`);
        setForm(null);
        return;
      }

      if (form.mode === 'create') {
        const payload: CreateJobRequest = {
          serverId: form.serverId,
          name: form.name.trim(),
          schedule: form.schedule.trim(),
          command: usingScript ? '' : form.command.trim(),
          ...(usingScript
            ? { scriptContent: form.scriptContent, scriptLanguage: form.scriptLanguage }
            : {}),
          description: form.description.trim() || undefined,
          logFile: form.logFile.trim() || undefined,
          enabled: form.enabled,
        };
        const res = await fetchWithPin(
          '/api/jobs',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          `Enter PIN to create job ${payload.name}.`,
        );
        const body = (await res.json().catch(() => ({}))) as { error?: string; snapshot?: JobsSnapshot };
        if (!res.ok) throw new Error(body.error || `Create failed (${res.status})`);
        if (body.snapshot) setSnapshot(body.snapshot);
        else void fetchJobs(true);
        showToast('ok', `Created job ${payload.name}`);
      } else if (form.cronId) {
        const payload: UpdateJobRequest = {
          name: form.name.trim(),
          schedule: form.schedule.trim(),
          command: form.command.trim(),
          description: form.description.trim(),
          logFile: form.logFile.trim(),
          enabled: form.enabled,
        };
        const res = await fetchWithPin(
          `/api/jobs/${encodeURIComponent(form.serverId)}/${encodeURIComponent(form.cronId)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          `Enter PIN to update job ${form.name.trim()}.`,
        );
        const body = (await res.json().catch(() => ({}))) as { error?: string; snapshot?: JobsSnapshot };
        if (!res.ok) throw new Error(body.error || `Update failed (${res.status})`);
        if (body.snapshot) setSnapshot(body.snapshot);
        else void fetchJobs(true);
        showToast('ok', `Updated job ${form.name.trim()}`);
      }
      setForm(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setFormSaving(false);
    }
  };

  const allJobs = useMemo(() => snapshot?.jobs ?? [], [snapshot]);
  const scopedJobs = useMemo(
    () => allJobs.filter((j) => showSystem || !j.isSystem),
    [allJobs, showSystem],
  );
  const systemCount = useMemo(() => allJobs.filter((j) => j.isSystem).length, [allJobs]);

  const hourlyDistribution = useMemo(() => {
    const bins: ManagedJob[][] = Array.from({ length: 24 }, () => []);
    for (const j of scopedJobs) {
      if (!j.enabled) continue;
      const hrs = getScheduleHoursUtc(j.schedule);
      // Skip "every hour" jobs from dominating the timeline bar heights when plotting specific slots
      if (hrs.length >= 16) continue;
      for (const h of hrs) bins[h].push(j);
    }
    return bins;
  }, [scopedJobs]);

  const maxBin = Math.max(1, ...hourlyDistribution.map((b) => b.length));

  const filteredJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scopedJobs.filter((j) => {
      if (hostFilter && j.serverId !== hostFilter) return false;
      if (kindFilter !== 'all' && j.kind !== kindFilter) return false;
      if (selectedHour !== null) {
        const hrs = getScheduleHoursUtc(j.schedule);
        if (!hrs.includes(selectedHour)) return false;
      }
      if (
        q &&
        !j.name.toLowerCase().includes(q) &&
        !j.command.toLowerCase().includes(q) &&
        !j.serverName.toLowerCase().includes(q) &&
        !(j.description || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [scopedJobs, hostFilter, kindFilter, selectedHour, query]);

  const summary = useMemo(() => {
    const active = scopedJobs.filter((j) => j.enabled).length;
    const running = scopedJobs.filter((j) => j.status === 'running').length;
    const failed = scopedJobs.filter((j) => j.status === 'failed').length;
    const paused = scopedJobs.filter((j) => !j.enabled).length;
    const nextJob = [...scopedJobs]
      .filter((j) => j.enabled && j.nextRunAt && !Number.isNaN(Date.parse(j.nextRunAt)))
      .sort((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!))[0];
    const healthPct = scopedJobs.length > 0 ? Math.round(((scopedJobs.length - failed) / scopedJobs.length) * 100) : 100;
    return { total: scopedJobs.length, active, running, failed, paused, nextJob, healthPct };
  }, [scopedJobs]);

  const filteredLogLines = useMemo(() => {
    const lines = logData?.lines ?? [];
    const q = logFilter.trim().toLowerCase();
    return q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines;
  }, [logData, logFilter]);

  return (
    <div className="space-y-4">
      {/* Feedback Banner */}
      {toast && (
        <div
          role="status"
          className={`rounded-2xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-2 ${
            toast.tone === 'ok' ? 'pill-ok' : 'pill-err'
          }`}
        >
          <span>{privacy.redactText(toast.text)}</span>
          <button type="button" onClick={() => setToast(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
            ×
          </button>
        </div>
      )}

      {/* Summary & 24h Schedule Graph */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        <div className="liquid-glass rounded-2xl p-4 sm:p-5 lg:col-span-5 flex items-center justify-between gap-4">
          <DonutRing
            percent={summary.healthPct}
            stroke={summary.failed > 0 ? '#f28b96' : '#68b897'}
            size={68}
            value={`${summary.healthPct}%`}
          />
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-x-5 gap-y-2.5 flex-1 min-w-0">
            <div>
              <span className="block text-[11px] ink-3">Homelab</span>
              <span className="font-mono text-lg font-semibold ink-1 tabular-nums">{summary.total}</span>
            </div>
            <div>
              <span className="block text-[11px] ink-3">Running</span>
              <span className={`font-mono text-lg font-semibold tabular-nums ${summary.running > 0 ? 'text-sky-400' : 'ink-1'}`}>
                {summary.running}
              </span>
            </div>
            <div>
              <span className="block text-[11px] ink-3">Failed</span>
              <span className={`font-mono text-lg font-semibold tabular-nums ${summary.failed > 0 ? 'text-rose-400' : 'ink-1'}`}>
                {summary.failed}
              </span>
            </div>
            <div className="min-w-0">
              <span className="block text-[11px] ink-3">Next Up</span>
              <span className="block truncate font-mono text-sm font-semibold ink-1 tabular-nums">
                {summary.nextJob ? formatCountdown(summary.nextJob.nextRunAt) || '—' : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* 24h UTC Schedule Timeline */}
        <div className="liquid-glass rounded-2xl p-4 sm:p-5 lg:col-span-7 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#6ba8f5]" />
              <h2 className="text-sm font-semibold tracking-tight ink-1">24h Schedule (UTC)</h2>
            </div>
            {selectedHour !== null ? (
              <button
                type="button"
                onClick={() => setSelectedHour(null)}
                className="surface-chip rounded-full px-2.5 py-0.5 text-[11px] font-mono ink-2 hover:ink-1 cursor-pointer"
              >
                {String(selectedHour).padStart(2, '0')}:00 ×
              </button>
            ) : (
              <span className="text-[11px] ink-3">Click an hour to filter</span>
            )}
          </div>

          <div className="grid grid-cols-24 gap-[2px] sm:gap-1 items-end h-[58px] pt-2" role="group" aria-label="Jobs scheduled by UTC hour">
            {hourlyDistribution.map((bucket, hour) => {
              const active = selectedHour === hour;
              const pct = bucket.length > 0 ? Math.max(24, Math.round((bucket.length / maxBin) * 100)) : 8;
              const color = bucket[0] ? hostColorMap.get(bucket[0].serverId) || '#6ba8f5' : undefined;
              return (
                <button
                  key={hour}
                  type="button"
                  onClick={() => setSelectedHour(active ? null : hour)}
                  title={`${String(hour).padStart(2, '0')}:00 UTC · ${
                    bucket.length > 0 ? bucket.map((b) => b.name).join(', ') : 'No scheduled runs'
                  }`}
                  className="flex flex-col items-center justify-end h-full gap-1 cursor-pointer group"
                >
                  <span
                    className={`h-full w-full origin-bottom rounded-sm motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[var(--ease-out)] ${
                      active
                        ? 'ring-1 ring-white/80 brightness-125'
                        : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:brightness-125'
                    }`}
                    style={{
                      transform: `scaleY(${Math.max(0, Math.min(1, pct / 100))})`,
                      backgroundColor: bucket.length > 0 ? color : 'var(--ring-track, rgba(255,255,255,0.08))',
                      opacity: bucket.length > 0 ? (active ? 1 : 0.85) : 0.45,
                    }}
                  />
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono ink-3 tabular-nums">
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>23:00</span>
          </div>
        </div>
      </section>

      {/* Toolbar */}
      <div className="glass-tile rounded-2xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {linuxServers.length > 1 && (
            <div className="glass-segment">
              <button
                type="button"
                aria-pressed={hostFilter === null}
                onClick={() => setHostFilter(null)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  hostFilter === null ? 'ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                All Hosts
              </button>
              {linuxServers.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={hostFilter === s.id}
                  onClick={() => setHostFilter(hostFilter === s.id ? null : s.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                    hostFilter === s.id ? 'ink-1' : 'ink-3 hover:ink-1'
                  }`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: hostColorMap.get(s.id) }}
                  />
                  {privacy.redactHostName(s.id, s.name)}
                </button>
              ))}
            </div>
          )}

          <div className="glass-segment">
            {(['all', 'cron', 'systemd-timer'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kindFilter === k}
                onClick={() => setKindFilter(k)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  kindFilter === k ? 'ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                {k === 'all' ? 'All' : k === 'cron' ? 'Cron' : 'Systemd'}
              </button>
            ))}
          </div>

          {systemCount > 0 && (
            <button
              type="button"
              aria-pressed={showSystem}
              onClick={() => setShowSystem((v) => !v)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                showSystem ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
              }`}
            >
              OS Timers ({systemCount})
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-end">
          <div className="relative flex-1 sm:w-52 lg:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter jobs…"
              aria-label="Filter jobs"
              className="glass-input w-full rounded-xl pl-8 pr-3 py-1.5 text-xs ink-1"
            />
          </div>
          <button
            type="button"
            onClick={() => void fetchJobs(false)}
            disabled={loading}
            aria-label="Refresh jobs"
            className="surface-chip flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            disabled={readOnly || linuxServers.length === 0}
            onClick={openCreateForm}
            title={readOnly ? 'Disabled in READ_ONLY mode' : 'Create a new scheduled cron job'}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            New Job
          </button>
        </div>
      </div>

      {/* Host Connection Errors */}
      {snapshot && Object.keys(snapshot.serverErrors).length > 0 && (
        <div className="space-y-1.5">
          {Object.entries(snapshot.serverErrors).map(([srvId, msg]) => (
            <div key={srvId} className="pill-warn rounded-xl border px-3.5 py-2 text-xs flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                <strong>{privacy.redactHostName(srvId, srvId)}:</strong> {privacy.redactText(msg)}
              </span>
            </div>
          ))}
        </div>
      )}

      {error && <div className="pill-err rounded-xl border px-3.5 py-2.5 text-xs">{privacy.redactText(error)}</div>}

      {/* Job List */}
      {loading && !snapshot ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="liquid-glass rounded-2xl p-4 h-28 animate-pulse" />
          ))}
        </div>
      ) : filteredJobs.length === 0 ? (
        <div className="liquid-glass rounded-2xl p-10 text-center space-y-2">
          <CalendarClock className="w-6 h-6 mx-auto ink-3 opacity-60" />
          <p className="text-xs ink-2">No jobs match the current filters.</p>
          {(hostFilter || kindFilter !== 'all' || selectedHour !== null || query) && (
            <button
              type="button"
              onClick={() => {
                setHostFilter(null);
                setKindFilter('all');
                setSelectedHour(null);
                setQuery('');
              }}
              className="liquid-pill rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {filteredJobs.map((job) => {
            const st = statusPill(job.status);
            const isBusy = busyJobId === job.id;
            const humanSched = describeCronSchedule(job.schedule);
            const nextCd = formatCountdown(job.nextRunAt);
            const lastRel = formatRelativeTimestamp(job.lastRunAt);
            const hostColor = hostColorMap.get(job.serverId) || '#6ba8f5';

            return (
              <article
                key={job.id}
                className="glass-tile rounded-2xl p-4 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-3 min-w-0">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold tracking-tight ink-1 truncate">
                        {job.name}
                      </h3>
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium surface-chip ink-2"
                      >
                        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: hostColor }} />
                        {privacy.redactHostName(job.serverId, job.serverName)}
                      </span>
                      <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3 uppercase">
                        {job.kind === 'systemd-timer' ? 'systemd' : 'cron'}
                      </span>
                    </div>
                    {job.description && (
                      <p className="text-xs ink-3 truncate">{privacy.redactText(job.description)}</p>
                    )}
                  </div>

                  <span className={`inline-flex items-center gap-1.5 shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${st.className}`}>
                    {job.status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />}
                    {st.label}
                  </span>
                </div>

                {/* Schedule + Command Strip */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono ink-2 border-t border-white/[0.06] pt-2.5">
                  <span title={`Raw schedule: ${job.schedule}`} className="inline-flex items-center gap-1 ink-1">
                    <Clock className="w-3 h-3 ink-3" />
                    {humanSched}
                  </span>
                  {nextCd && <span className="ink-3 tabular-nums">next {nextCd}</span>}
                  {lastRel && <span className="ink-3 tabular-nums">last {lastRel}</span>}
                  {job.lastExitCode !== undefined && job.lastExitCode !== 0 && (
                    <span className="text-rose-400">exit {job.lastExitCode}</span>
                  )}
                </div>

                <div
                  title={privacy.redactText(job.command)}
                  className="truncate rounded-xl surface-chip px-2.5 py-1.5 font-mono text-[11px] ink-3"
                >
                  {privacy.redactText(job.command)}
                </div>

                {/* Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {job.status === 'running' ? (
                      <button
                        type="button"
                        disabled={isBusy || readOnly}
                        onClick={() => void runAction(job, 'stop')}
                        className="pill-err inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        Stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy || readOnly}
                        onClick={() => void runAction(job, 'trigger')}
                        className="liquid-pill inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                        Run Now
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => openLogs(job)}
                      className="surface-chip inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
                    >
                      <ScrollText className="w-3.5 h-3.5" />
                      Logs
                    </button>

                    {job.scriptPath && (
                      <button
                        type="button"
                        onClick={() => void openScriptEditor(job)}
                        title={`View or edit ${job.scriptPath}`}
                        className="surface-chip inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5" />
                        Script
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={isBusy || readOnly}
                      onClick={() => void runAction(job, job.enabled ? 'disable' : 'enable')}
                      title={job.enabled ? 'Pause schedule' : 'Resume schedule'}
                      aria-label={job.enabled ? `Pause ${job.name}` : `Resume ${job.name}`}
                      className="surface-chip flex h-8 w-8 items-center justify-center rounded-lg ink-2 hover:ink-1 cursor-pointer disabled:opacity-50"
                    >
                      {job.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    </button>

                    {job.kind === 'cron' && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy || readOnly}
                          onClick={() => openEditForm(job)}
                          title="Edit cron job"
                          aria-label={`Edit ${job.name}`}
                          className="surface-chip flex h-8 w-8 items-center justify-center rounded-lg ink-2 hover:ink-1 cursor-pointer disabled:opacity-50"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteId === job.id ? (
                          <button
                            type="button"
                            disabled={isBusy || readOnly}
                            onClick={() => void runAction(job, 'delete')}
                            className="pill-err rounded-lg border px-2.5 h-8 text-xs font-semibold cursor-pointer"
                          >
                            Confirm Delete
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy || readOnly}
                            onClick={() => setConfirmDeleteId(job.id)}
                            title="Delete cron job"
                            aria-label={`Delete ${job.name}`}
                            className="surface-chip flex h-8 w-8 items-center justify-center rounded-lg ink-3 hover:text-rose-400 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Slide-over Logs Drawer */}
      <DetailSideCard
        open={Boolean(logJob)}
        wide
        title={logJob ? `${logJob.name} Logs` : 'Job Logs'}
        subtitle={
          logJob
            ? `${privacy.redactHostName(logJob.serverId, logJob.serverName)} · ${logData?.logTarget || logJob.target}`
            : undefined
        }
        onClose={() => setLogJob(null)}
        footer={
          logJob ? (
            <>
              <button
                type="button"
                disabled={readOnly || busyJobId === logJob.id}
                onClick={() => void runAction(logJob, logJob.status === 'running' ? 'stop' : 'trigger')}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {logJob.status === 'running' ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3" />}
                {logJob.status === 'running' ? 'Stop' : 'Run Now'}
              </button>
              <button
                type="button"
                onClick={() => void fetchLogs(logJob)}
                className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${logLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  const text = filteredLogLines.join('\n');
                  void copyToClipboard(text, { toastLabel: 'Copied job logs' }).then((ok) => {
                    if (ok) {
                      setLogCopied(true);
                      setTimeout(() => setLogCopied(false), 1400);
                    }
                  });
                }}
                className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
              >
                {logCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {logCopied ? 'Copied' : 'Copy'}
              </button>
            </>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
            <input
              type="text"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
              placeholder="Filter log lines…"
              className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs ink-1"
            />
          </div>
          <div className="rounded-2xl border border-white/[0.08] bg-black/40 p-3.5 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[60vh] space-y-0.5">
            {logLoading ? (
              <p className="ink-3">Loading logs…</p>
            ) : filteredLogLines.length > 0 ? (
              filteredLogLines.map((line, idx) => {
                const redacted = privacy.redactText(line);
                const isExplicitOk = /\[OK\]|\[DONE\]|exit code 0\b/i.test(redacted);
                const isExplicitErr =
                  !isExplicitOk &&
                  /\[ERR(?:OR)?\]|\[FAIL\]|\b(?:fatal|exception|traceback|permission denied)\b|\bfailed\b|exit code [1-9]/i.test(
                    redacted,
                  );
                const tone = isExplicitErr
                  ? 'text-rose-300'
                  : isExplicitOk
                    ? 'text-emerald-300'
                    : /\[WARN(?:ING)?\]/i.test(redacted)
                      ? 'text-amber-300'
                      : 'ink-1';
                return (
                  <div key={idx} className={`${tone} whitespace-pre-wrap break-words`}>
                    {redacted}
                  </div>
                );
              })
            ) : (
              <p className="ink-3">No matching log lines.</p>
            )}
          </div>
        </div>
      </DetailSideCard>

      {/* Slide-over Script Editor Drawer */}
      <DetailSideCard
        open={Boolean(scriptJob)}
        wide
        title={scriptJob ? `${scriptJob.name} Script` : 'Job Script'}
        subtitle={scriptMeta?.path || scriptJob?.scriptPath}
        onClose={() => setScriptJob(null)}
        footer={
          scriptJob ? (
            <>
              <button
                type="button"
                disabled={readOnly || busyJobId === scriptJob.id}
                onClick={() => void runAction(scriptJob, 'trigger')}
                className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3 h-3" />
                Run Now
              </button>
              <button
                type="button"
                disabled={readOnly || !scriptMeta?.writable || scriptSaving || scriptLoading}
                onClick={() => void saveScript()}
                className="liquid-pill ml-auto inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {scriptSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                Save Script
              </button>
            </>
          ) : undefined
        }
      >
        <div className="space-y-3 text-xs">
          {scriptError && <div className="pill-err rounded-xl border px-3 py-2">{privacy.redactText(scriptError)}</div>}
          {scriptMeta && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="surface-chip rounded-lg px-2 py-0.5 font-mono text-[11px] ink-2 uppercase">
                {scriptMeta.language}
              </span>
              <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                readOnly || !scriptMeta.writable ? 'pill-warn' : 'pill-ok'
              }`}>
                {readOnly ? 'Read-only mode' : scriptMeta.writable ? 'Editable · chmod 0755' : 'System read-only'}
              </span>
            </div>
          )}
          <textarea
            value={scriptLoading ? 'Loading script…' : scriptDraft}
            readOnly={scriptLoading || readOnly || !scriptMeta?.writable}
            onChange={(e) => setScriptDraft(e.target.value)}
            spellCheck={false}
            wrap="off"
            rows={20}
            className="w-full min-h-[380px] h-[58dvh] rounded-2xl border border-white/[0.08] bg-black/45 p-3.5 font-mono text-[12px] leading-relaxed ink-1 overflow-x-auto focus:outline-none focus:ring-2 focus:ring-[#6ba8f5]/40 read-only:opacity-80"
          />
        </div>
      </DetailSideCard>

      {/* Slide-over Create / Edit Cron Job Drawer */}
      <DetailSideCard
        open={Boolean(form)}
        title={form?.mode === 'edit' ? `Edit ${form.name}` : 'Create Scheduled Job'}
        subtitle="Backed up before write · instant trigger, stop & logs"
        onClose={() => setForm(null)}
        footer={
          form ? (
            <>
              <button
                type="button"
                onClick={() => setForm(null)}
                className="surface-chip rounded-full px-4 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="job-editor-form"
                disabled={formSaving}
                className="liquid-pill ml-auto inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {formSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {form.mode === 'edit' ? 'Save Changes' : 'Create Job'}
              </button>
            </>
          ) : undefined
        }
      >
        {form && (
          <form id="job-editor-form" onSubmit={(e) => void handleSaveForm(e)} className="space-y-4 text-xs">
            {formError && <div className="pill-err rounded-xl border px-3 py-2">{formError}</div>}

            <div className="space-y-1.5">
              <label className="block font-medium ink-2" htmlFor="job-server">Target Server</label>
              <GlassSelect
                id="job-server"
                disabled={form.mode === 'edit'}
                ariaLabel="Target server"
                value={form.serverId}
                onChange={(val) => setForm({ ...form, serverId: val })}
                options={linuxServers.map((s) => ({
                  value: s.id,
                  label: privacy.redactHostName(s.id, s.name),
                }))}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium ink-2" htmlFor="job-name">Name</label>
              <input
                id="job-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Nightly DB Backup"
                className="glass-input w-full rounded-xl px-3 py-2 ink-1"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="font-medium ink-2" htmlFor="job-schedule">Schedule (UTC)</label>
                <span className="font-mono text-[11px] ink-3">
                  {isValidCronSchedule(form.schedule)
                    ? describeCronSchedule(form.schedule)
                    : 'Invalid expression'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {CRON_PRESETS.map((preset) => (
                  <button
                    key={preset.schedule}
                    type="button"
                    onClick={() => setForm({ ...form, schedule: preset.schedule })}
                    className={`rounded-full px-2 py-1 text-[11px] font-medium cursor-pointer transition whitespace-nowrap ${
                      form.schedule === preset.schedule ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <input
                id="job-schedule"
                type="text"
                required
                value={form.schedule}
                onChange={(e) => setForm({ ...form, schedule: e.target.value })}
                placeholder="0 3 * * *"
                className="glass-input w-full rounded-xl px-3 py-2 font-mono ink-1"
              />
            </div>

            {form.mode === 'create' && (
              <div className="glass-segment">
                {(['command', 'script'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={form.execMode === m}
                    onClick={() => setForm({ ...form, execMode: m })}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium cursor-pointer transition ${
                      form.execMode === m ? 'ink-1' : 'ink-3 hover:ink-1'
                    }`}
                  >
                    {m === 'command' ? 'Command' : 'Write Script'}
                  </button>
                ))}
              </div>
            )}

            {form.mode === 'create' && form.execMode === 'script' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-medium ink-2" htmlFor="job-script-lang">Script</label>
                  <GlassSelect
                    id="job-script-lang"
                    size="sm"
                    menuAlign="right"
                    className="w-36"
                    ariaLabel="Script language"
                    value={form.scriptLanguage}
                    onChange={(val) => {
                      const lang = val as ScriptLang;
                      setForm({ ...form, scriptLanguage: lang, scriptContent: SCRIPT_TEMPLATES[lang] });
                    }}
                    options={[
                      { value: 'bash', label: 'Bash', hint: '.sh' },
                      { value: 'python', label: 'Python', hint: '.py' },
                      { value: 'sh', label: 'POSIX sh', hint: '.sh' },
                      { value: 'node', label: 'Node', hint: '.mjs' },
                    ]}
                  />
                </div>
                <textarea
                  value={form.scriptContent}
                  onChange={(e) => setForm({ ...form, scriptContent: e.target.value })}
                  spellCheck={false}
                  rows={8}
                  className="w-full rounded-xl border border-white/[0.08] bg-black/45 p-3 font-mono text-[11.5px] leading-relaxed ink-1 focus:outline-none focus:ring-2 focus:ring-[#6ba8f5]/40"
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="block font-medium ink-2" htmlFor="job-command">Command</label>
                <input
                  id="job-command"
                  type="text"
                  required
                  value={form.command}
                  onChange={(e) => setForm({ ...form, command: e.target.value })}
                  placeholder="/usr/local/bin/backup.sh"
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono ink-1"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block font-medium ink-2" htmlFor="job-log">Log File (optional)</label>
              <input
                id="job-log"
                type="text"
                value={form.logFile}
                onChange={(e) => setForm({ ...form, logFile: e.target.value })}
                placeholder="/home/user/.local/state/house-tour-jobs/backup.log"
                className="glass-input w-full rounded-xl px-3 py-2 font-mono ink-1"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium ink-2" htmlFor="job-desc">Description (optional)</label>
              <input
                id="job-desc"
                type="text"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Short note shown on the job card"
                className="glass-input w-full rounded-xl px-3 py-2 ink-1"
              />
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl surface-chip px-3.5 py-2.5 cursor-pointer">
              <span className="font-medium ink-1">Enable schedule immediately</span>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="h-4 w-4 accent-[#6ba8f5]"
              />
            </label>
          </form>
        )}
      </DetailSideCard>
    </div>
  );
};
