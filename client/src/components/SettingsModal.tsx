import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bot,
  Check,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  AppInsight,
  BackdropTheme,
  SanitizedHomelabConfig,
} from '../../../shared/types';
import {
  INTEGRATION_SECRET_GROUPS,
  getIntegrationSecretMeta,
  getSecretKeyForInsightType,
  orderIntegrationGroupsForConfig,
  type IntegrationGroupId,
} from '../utils/integrations';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { normalizeBackdropTheme, type CanonicalBackdropTheme } from './CozyBackdrop';

export {
  INTEGRATION_SECRET_GROUPS,
  getIntegrationSecretMeta,
  getSecretKeyForInsightType,
};

export interface AppearanceSettings {
  theme: BackdropTheme;
  backdropDim: number;
  flowSpeedSec: number;
  refreshIntervalSec: number;
  compactCards: boolean;
  showMascots: boolean;
}

export type SettingsTab = 'appearance' | 'integrations';

export interface SaveSecretsResult {
  ok: boolean;
  demoMode?: boolean;
  configuredSecretKeys?: string[];
  envSecretKeys?: string[];
  error?: string;
}

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  highlightSecretKey?: string | null;
  settings: AppearanceSettings;
  config: SanitizedHomelabConfig;
  appInsights: Record<string, AppInsight>;
  staticDemo: boolean;
  onChangeAppearance: (next: AppearanceSettings) => void;
  onResetAppearance: () => void;
  onSaveSecrets: (updates: Record<string, string>) => Promise<SaveSecretsResult>;
  onClose: () => void;
}

export const THEME_OPTIONS: ReadonlyArray<{
  id: CanonicalBackdropTheme;
  label: string;
  description: string;
  swatch: string;
}> = [
  {
    id: 'graphite',
    label: 'Graphite',
    description: 'Cool slate dark liquid glass',
    swatch: 'from-zinc-600 via-zinc-800 to-zinc-950',
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    description: 'Deep OLED black glass',
    swatch: 'from-neutral-700 via-neutral-900 to-black',
  },
  {
    id: 'warm-charcoal',
    label: 'Warm Carbon',
    description: 'Warm tungsten charcoal glass',
    swatch: 'from-stone-600 via-stone-800 to-stone-950',
  },
  {
    id: 'white',
    label: 'Frost White',
    description: 'Daylight frosted light glass',
    swatch: 'from-white via-slate-100 to-sky-100',
  },
];

function sliderFillStyle(value: number, min: number, max: number): React.CSSProperties {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return { '--slider-fill': `${pct.toFixed(1)}%` } as React.CSSProperties;
}

function DarkSwitch({
  checked,
  onChange,
  label,
  icon,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-xl px-1.5 py-1.5 text-left cursor-pointer group hover:bg-white/[0.03] transition"
    >
      <span className="inline-flex items-center gap-2 ink-1 transition">
        {icon}
        {label}
      </span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border motion-safe:transition-colors duration-200 ease-[var(--ease-out)] ${
          checked ? 'bg-emerald-500/25 border-emerald-500/45' : 'surface-chip'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm motion-safe:transition-transform duration-200 ease-[var(--ease-out)] ${
            checked ? 'translate-x-4 bg-emerald-400' : 'translate-x-0.5 bg-zinc-400'
          }`}
        />
      </span>
    </button>
  );
}

interface IntegrationTelemetryHint {
  tone: 'ok' | 'warn' | 'err' | 'neutral';
  label: string;
  title: string;
}

function resolveIntegrationTelemetryHint(
  groupId: IntegrationGroupId,
  apps: ReadonlyArray<AppConfig>,
  appInsights: Record<string, AppInsight>,
  config: SanitizedHomelabConfig,
  configuredKeys: Set<string>,
): IntegrationTelemetryHint | null {
  if (groupId === 'tailscale') {
    if (!config.tailscale) return null;
    if (configuredKeys.has('TAILSCALE_API_KEY')) {
      return {
        tone: 'ok',
        label: 'Key active',
        title: 'TAILSCALE_API_KEY is configured for tailnet REST API sync.',
      };
    }
    if (config.tailscale.policySource === 'tailscale-api') {
      return {
        tone: 'warn',
        label: 'Key needed',
        title: 'TAILSCALE_API_KEY is required when policySource is tailscale-api.',
      };
    }
    return null;
  }

  const matchingApps = apps.filter((a) => a.insightConfig?.type === groupId);
  if (matchingApps.length === 0) return null;

  const insights = matchingApps
    .map((a) => appInsights[a.id])
    .filter((ins): ins is AppInsight => Boolean(ins));

  if (insights.length === 0) return null;

  const okInsight = insights.find((i) => i.status === 'ok');
  if (okInsight) {
    return {
      tone: 'ok',
      label: 'Telemetry OK',
      title: okInsight.summary,
    };
  }

  const authErrorInsight = insights.find(
    (i) =>
      i.status === 'degraded' &&
      /auth error|auth failed|invalid credentials|http 401|http 403/i.test(i.summary),
  );
  if (authErrorInsight) {
    return {
      tone: 'err',
      label: 'Auth error',
      title: authErrorInsight.summary,
    };
  }

  const authNeededInsight = insights.find((i) => i.status === 'auth-needed');
  if (authNeededInsight) {
    return {
      tone: 'warn',
      label: 'Key needed',
      title: authNeededInsight.summary,
    };
  }

  const degradedInsight = insights.find((i) => i.status === 'degraded');
  if (degradedInsight) {
    return {
      tone: 'warn',
      label: 'Degraded',
      title: degradedInsight.summary,
    };
  }

  const offlineInsight = insights.find((i) => i.status === 'offline');
  if (offlineInsight) {
    return {
      tone: 'neutral',
      label: 'Offline',
      title: offlineInsight.summary,
    };
  }

  return null;
}

const TELEMETRY_PILL_CLASSES: Record<IntegrationTelemetryHint['tone'], string> = {
  ok: 'pill-ok',
  warn: 'pill-warn',
  err: 'pill-err',
  neutral: 'surface-chip ink-3',
};

/**
 * Unified modal housing dashboard Appearance preferences and the Integrations & API Keys vault.
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab,
  highlightSecretKey,
  settings,
  config,
  appInsights,
  staticDemo,
  onChangeAppearance,
  onResetAppearance,
  onSaveSecrets,
  onClose,
}) => {
  const resolvedInitialTab: SettingsTab =
    initialTab ?? (highlightSecretKey ? 'integrations' : 'appearance');
  const [activeTab, setActiveTab] = useState<SettingsTab>(resolvedInitialTab);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [clearedKeys, setClearedKeys] = useState<Set<string>>(() => new Set());
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    demoMode: boolean;
    message: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const needsInitialFocusRef = useRef(false);
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const appearanceTabRef = useRef<HTMLButtonElement | null>(null);
  const integrationsTabRef = useRef<HTMLButtonElement | null>(null);
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const envSecretSet = useMemo(
    () => new Set(config.envSecretKeys || []),
    [config.envSecretKeys],
  );
  const configuredSecretSet = useMemo(
    () => new Set(config.configuredSecretKeys || []),
    [config.configuredSecretKeys],
  );

  const highlightedMeta = useMemo(
    () => getIntegrationSecretMeta(highlightSecretKey),
    [highlightSecretKey],
  );

  const orderedGroups = useMemo(
    () =>
      orderIntegrationGroupsForConfig({
        apps: config.apps,
        integrations: config.integrations,
        tailscale: config.tailscale,
      }),
    [config.apps, config.integrations, config.tailscale],
  );

  const activeGroups = useMemo(
    () => orderedGroups.filter((entry) => entry.activeInStack),
    [orderedGroups],
  );
  const otherGroups = useMemo(
    () => orderedGroups.filter((entry) => !entry.activeInStack),
    [orderedGroups],
  );

  const authAttentionCount = useMemo(() => {
    let count = 0;
    for (const app of config.apps) {
      const type = app.insightConfig?.type;
      if (!type || !getSecretKeyForInsightType(type)) continue;
      const ins = appInsights[app.id];
      if (
        ins?.status === 'auth-needed' ||
        (ins?.status === 'degraded' &&
          /auth error|auth failed|invalid credentials|http 401|http 403/i.test(ins.summary))
      ) {
        count++;
      }
    }
    return count;
  }, [config.apps, appInsights]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      needsInitialFocusRef.current = true;
      setActiveTab(resolvedInitialTab);
      setDraftValues({});
      setClearedKeys(new Set());
      setRevealedKeys(new Set());
      setSaveFeedback(null);
      setSaveError(null);
    } else if (open) {
      setActiveTab(resolvedInitialTab);
    } else {
      needsInitialFocusRef.current = false;
    }
    wasOpenRef.current = open;
  }, [open, resolvedInitialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const shouldFocusInitialTab = needsInitialFocusRef.current;
    needsInitialFocusRef.current = false;

    const frame = window.requestAnimationFrame(() => {
      if (activeTab === 'integrations' && highlightedMeta) {
        const card = groupRefs.current[highlightedMeta.group.id];
        const scroller = modalBodyRef.current;
        if (card && scroller) {
          const cardRect = card.getBoundingClientRect();
          const scrollerRect = scroller.getBoundingClientRect();
          const targetTop =
            scroller.scrollTop +
            (cardRect.top - scrollerRect.top) -
            (scrollerRect.height - cardRect.height) / 2;
          const reduceMotion =
            typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          scroller.scrollTo({ top: Math.max(0, targetTop), behavior: reduceMotion ? 'auto' : 'smooth' });
        }
        const input = inputRefs.current[highlightedMeta.field.key];
        if (
          input &&
          !input.disabled &&
          typeof window !== 'undefined' &&
          window.matchMedia('(pointer: fine)').matches
        ) {
          input.focus();
          return;
        }
      }
      if (shouldFocusInitialTab) {
        const tabBtn =
          activeTab === 'integrations' ? integrationsTabRef.current : appearanceTabRef.current;
        tabBtn?.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, activeTab, highlightedMeta]);

  const pendingUpdates = useMemo(() => {
    const updates: Record<string, string> = {};
    for (const [key, raw] of Object.entries(draftValues)) {
      if (envSecretSet.has(key)) continue;
      const trimmed = raw.trim();
      if (trimmed) {
        updates[key] = trimmed;
      }
    }
    for (const key of clearedKeys) {
      if (envSecretSet.has(key)) continue;
      if (!(key in updates)) {
        updates[key] = '';
      }
    }
    return updates;
  }, [draftValues, clearedKeys, envSecretSet]);

  const dirtyCount = Object.keys(pendingUpdates).length;

  if (!open || typeof document === 'undefined') return null;

  const activeTheme = normalizeBackdropTheme(settings.theme);
  const updateAppearance = <K extends keyof AppearanceSettings>(
    key: K,
    val: AppearanceSettings[K],
  ) => {
    onChangeAppearance({ ...settings, [key]: val });
  };

  const handleDraftChange = (key: string, value: string) => {
    setSaveFeedback(null);
    setSaveError(null);
    setDraftValues((prev) => ({ ...prev, [key]: value }));
    if (value.trim()) {
      setClearedKeys((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleMarkClear = (key: string) => {
    setSaveFeedback(null);
    setSaveError(null);
    setDraftValues((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setClearedKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const handleUndoClear = (key: string) => {
    setSaveFeedback(null);
    setSaveError(null);
    setClearedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleDiscard = () => {
    setDraftValues({});
    setClearedKeys(new Set());
    setSaveFeedback(null);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (config.readOnly || saving || dirtyCount === 0) return;
    setSaving(true);
    setSaveFeedback(null);
    setSaveError(null);
    try {
      const res = await onSaveSecrets(pendingUpdates);
      if (!res.ok) {
        setSaveError(res.error || 'Failed to save integration secrets.');
        return;
      }
      setDraftValues({});
      setClearedKeys(new Set());
      setSaveFeedback({
        demoMode: Boolean(res.demoMode || staticDemo),
        message:
          res.demoMode || staticDemo
            ? staticDemo
              ? 'Updated in static demo sandbox memory (no disk write).'
              : 'Demo mode simulated save — secrets.json on disk was not modified.'
            : 'Saved secrets and synced live telemetry.',
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const renderGroupCard = (
    group: (typeof INTEGRATION_SECRET_GROUPS)[number],
    activeInStack: boolean,
  ) => {
    const accent = ACCENT_STYLES[group.accent] || ACCENT_STYLES.sky;
    const isHighlightedGroup = highlightedMeta?.group.id === group.id;
    const telemetryHint = resolveIntegrationTelemetryHint(
      group.id,
      config.apps,
      appInsights,
      config,
      configuredSecretSet,
    );

    return (
      <div
        key={group.id}
        ref={(el) => {
          groupRefs.current[group.id] = el;
        }}
        className={`liquid-glass-subtle rounded-2xl p-3.5 sm:p-4 space-y-3 transition ${
          isHighlightedGroup ? 'ring-1 ring-sky-400/55 border-sky-400/40' : ''
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${accent.badge}`}
            >
              {group.id === 'tailscale' ? (
                <Network className="w-4 h-4" />
              ) : (
                <AppIcon name={group.icon} className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-xs font-semibold ink-1">{group.name}</h3>
                {activeInStack && (
                  <span className="surface-chip rounded-full px-2 py-0.5 text-[10px] font-medium ink-2">
                    In stack
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] ink-3 leading-snug">{group.description}</p>
            </div>
          </div>

          {telemetryHint && (
            <span
              title={telemetryHint.title}
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${TELEMETRY_PILL_CLASSES[telemetryHint.tone]}`}
            >
              {telemetryHint.label}
            </span>
          )}
        </div>

        <div className="space-y-2.5">
          {group.fields.map((field) => {
            const isEnvManaged = envSecretSet.has(field.key);
            const isSaved = !isEnvManaged && configuredSecretSet.has(field.key);
            const isPendingClear = !isEnvManaged && clearedKeys.has(field.key);
            const draftVal = draftValues[field.key] ?? '';
            const hasDraft = draftVal.trim().length > 0;
            const isRevealed = revealedKeys.has(field.key);
            const isHighlightedField = highlightedMeta?.field.key === field.key;
            const inputId = `secret-${field.key}`;

            return (
              <div
                key={field.key}
                className={`rounded-xl border px-3 py-2.5 space-y-1.5 transition ${
                  isHighlightedField
                    ? 'border-sky-400/50 bg-sky-400/[0.06]'
                    : 'border-white/[0.06] bg-white/[0.025]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <label htmlFor={inputId} className="text-[11.5px] font-medium ink-1">
                      {field.label}
                    </label>
                    <code className="font-mono text-[10.5px] ink-3">{field.key}</code>
                  </div>

                  {isEnvManaged ? (
                    <span className="badge-sky inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0">
                      <Lock className="w-2.5 h-2.5" />
                      Managed via .env
                    </span>
                  ) : isPendingClear ? (
                    <span className="pill-warn rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0">
                      Will clear
                    </span>
                  ) : hasDraft ? (
                    <span className="badge-lavender rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0">
                      Pending save
                    </span>
                  ) : isSaved ? (
                    <span className="pill-ok inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0">
                      <Check className="w-2.5 h-2.5" />
                      Saved
                    </span>
                  ) : (
                    <span className="surface-chip rounded-full px-2 py-0.5 text-[10.5px] font-medium ink-3 shrink-0">
                      Not set
                    </span>
                  )}
                </div>

                {isEnvManaged ? (
                  <input
                    id={inputId}
                    type="text"
                    disabled
                    readOnly
                    value="Configured via environment variable (.env)"
                    aria-label={`${field.label} (${field.key}) managed via .env`}
                    className="surface-chip w-full rounded-xl px-3 py-1.5 text-xs font-mono ink-3 opacity-75 cursor-not-allowed"
                  />
                ) : (
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <input
                        ref={(el) => {
                          inputRefs.current[field.key] = el;
                        }}
                        id={inputId}
                        type={field.secret && !isRevealed ? 'password' : 'text'}
                        value={draftVal}
                        disabled={config.readOnly || saving}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(e) => handleDraftChange(field.key, e.target.value)}
                        placeholder={
                          isPendingClear
                            ? 'Marked for removal on save'
                            : isSaved
                              ? '•••••••••••• (Saved — enter new value to replace)'
                              : field.placeholder
                        }
                        className={`surface-chip w-full rounded-xl py-1.5 pl-3 text-xs font-mono ink-1 placeholder:text-zinc-500 focus:outline-none disabled:opacity-55 disabled:cursor-not-allowed ${
                          field.secret ? 'pr-9' : 'pr-3'
                        }`}
                      />
                      {field.secret && (
                        <button
                          type="button"
                          onClick={() => toggleReveal(field.key)}
                          disabled={config.readOnly || saving}
                          aria-label={isRevealed ? `Hide ${field.label}` : `Reveal ${field.label}`}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 ink-3 hover:ink-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {isRevealed ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>

                    {isSaved && !config.readOnly && (
                      isPendingClear ? (
                        <button
                          type="button"
                          onClick={() => handleUndoClear(field.key)}
                          disabled={saving}
                          className="surface-chip shrink-0 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-1 cursor-pointer disabled:opacity-50"
                        >
                          Undo
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleMarkClear(field.key)}
                          disabled={saving}
                          aria-label={`Clear ${field.key}`}
                          title={`Clear ${field.key} from secrets.json on save`}
                          className="surface-chip inline-flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span className="hidden sm:inline">Clear</span>
                        </button>
                      )
                    )}
                  </div>
                )}

                {isEnvManaged ? (
                  <p className="text-[10.5px] ink-3">
                    Locked because <code className="font-mono">{field.key}</code> is set in the
                    process environment and overrides <code className="font-mono">secrets.json</code>.
                  </p>
                ) : (
                  field.hint && <p className="text-[10.5px] ink-3">{field.hint}</p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="liquid-glass animate-sheet-in sm:animate-modal-in flex w-full max-w-2xl max-h-[90dvh] sm:max-h-[88dvh] flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="shrink-0 border-b border-white/[0.08] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="surface-chip flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
              <SlidersHorizontal className="w-4 h-4 ink-1" />
            </div>
            <div className="min-w-0">
              <h2 id="settings-modal-title" className="text-sm font-semibold tracking-tight ink-1">
                Settings
              </h2>
              <p className="truncate text-[11px] ink-3">
                Surface themes, telemetry cadence & integration vault
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div
              role="tablist"
              aria-label="Settings sections"
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const nextTab: SettingsTab =
                    activeTab === 'appearance' ? 'integrations' : 'appearance';
                  setActiveTab(nextTab);
                  const nextRef =
                    nextTab === 'integrations' ? integrationsTabRef.current : appearanceTabRef.current;
                  nextRef?.focus();
                }
              }}
              className="surface-chip flex items-center gap-1 rounded-full p-1"
            >
              <button
                ref={appearanceTabRef}
                id="settings-tab-appearance"
                type="button"
                role="tab"
                aria-selected={activeTab === 'appearance'}
                aria-controls="settings-panel-appearance"
                tabIndex={activeTab === 'appearance' ? 0 : -1}
                onClick={() => setActiveTab('appearance')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
                  activeTab === 'appearance' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Appearance
              </button>
              <button
                ref={integrationsTabRef}
                id="settings-tab-integrations"
                type="button"
                role="tab"
                aria-selected={activeTab === 'integrations'}
                aria-controls="settings-panel-integrations"
                tabIndex={activeTab === 'integrations' ? 0 : -1}
                onClick={() => setActiveTab('integrations')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
                  activeTab === 'integrations' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                Integrations
                {authAttentionCount > 0 && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-amber-400"
                    aria-label={`${authAttentionCount} integrations need attention`}
                  />
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="surface-chip rounded-xl p-1.5 ink-2 hover:ink-1 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Tab Body */}
        <div
          ref={modalBodyRef}
          className="scroll-pane flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4"
        >
          {activeTab === 'appearance' && (
            <div
              id="settings-panel-appearance"
              role="tabpanel"
              aria-labelledby="settings-tab-appearance"
              className="space-y-4"
            >
              <section className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Surface Theme
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {THEME_OPTIONS.map((t) => {
                    const active = activeTheme === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppearance('theme', t.id)}
                        className={`rounded-2xl p-2.5 text-left border transition cursor-pointer ${
                          active
                            ? 'liquid-pill ring-1 ring-current/25 ink-1'
                            : 'surface-chip opacity-85 hover:opacity-100 ink-2'
                        }`}
                      >
                        <div
                          className={`h-4 w-full rounded-full bg-gradient-to-r ${t.swatch} mb-2 border border-black/10`}
                        />
                        <span className="block truncate text-xs font-semibold ink-1">
                          {t.label}
                        </span>
                        <span className="mt-0.5 block truncate text-[10.5px] ink-3">
                          {t.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="liquid-glass-subtle rounded-2xl p-4 space-y-4 text-xs">
                <label className="block space-y-1.5">
                  <div className="flex justify-between ink-2">
                    <span>Background Dim</span>
                    <span className="font-mono ink-1 tabular-nums">
                      {Math.round(settings.backdropDim * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.45}
                    step={0.02}
                    value={settings.backdropDim}
                    style={sliderFillStyle(settings.backdropDim, 0, 0.45)}
                    onChange={(e) => updateAppearance('backdropDim', Number(e.target.value))}
                    className="glass-slider w-full"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex justify-between ink-2">
                    <span>Flow Line Speed</span>
                    <span className="font-mono ink-1 tabular-nums">
                      {settings.flowSpeedSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={4.5}
                    step={0.1}
                    value={settings.flowSpeedSec}
                    style={sliderFillStyle(settings.flowSpeedSec, 0.8, 4.5)}
                    onChange={(e) => updateAppearance('flowSpeedSec', Number(e.target.value))}
                    className="glass-slider w-full"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex justify-between ink-2">
                    <span>Live Metrics Refresh</span>
                    <span className="font-mono ink-1 tabular-nums">
                      {settings.refreshIntervalSec}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={30}
                    step={1}
                    value={settings.refreshIntervalSec}
                    style={sliderFillStyle(settings.refreshIntervalSec, 4, 30)}
                    onChange={(e) =>
                      updateAppearance('refreshIntervalSec', Number(e.target.value))
                    }
                    className="glass-slider w-full"
                  />
                </label>
              </section>

              <section className="liquid-glass-subtle rounded-2xl p-3 space-y-1 text-xs">
                <DarkSwitch
                  label="Node Mascots"
                  icon={<Bot className="w-3.5 h-3.5 ink-2" />}
                  checked={settings.showMascots}
                  onChange={(next) => updateAppearance('showMascots', next)}
                />
                <DarkSwitch
                  label="Compact Card Density"
                  checked={settings.compactCards}
                  onChange={(next) => updateAppearance('compactCards', next)}
                />
              </section>

              <button
                type="button"
                onClick={onResetAppearance}
                className="w-full rounded-2xl surface-chip py-2.5 text-xs font-medium ink-1 transition cursor-pointer"
              >
                Reset to Defaults
              </button>
            </div>
          )}

          {activeTab === 'integrations' && (
            <div
              id="settings-panel-integrations"
              role="tabpanel"
              aria-labelledby="settings-tab-integrations"
              className="space-y-4"
            >
              {/* Mode Guidance Banner */}
              {config.readOnly ? (
                <div className="pill-warn flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs">
                  <Shield className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Read-Only Mode Active (READ_ONLY=true)</p>
                    <p className="opacity-90 leading-relaxed">
                      In-app writes to <code className="font-mono">/api/secrets</code> are blocked
                      (HTTP 403). Add credentials via <code className="font-mono">.env</code> or{' '}
                      <code className="font-mono">HOMELAB_SECRETS</code> (
                      <code className="font-mono">config/secrets.json</code>) outside the UI.
                    </p>
                  </div>
                </div>
              ) : staticDemo ? (
                <div className="badge-sky flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Static Demo Sandbox</p>
                    <p className="opacity-90 leading-relaxed">
                      Changes simulate saved vault badges in browser memory only. No requests or
                      disk writes occur.
                    </p>
                  </div>
                </div>
              ) : config.demoMode ? (
                <div className="badge-sky flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Demo Mode Preview</p>
                    <p className="opacity-90 leading-relaxed">
                      Backend demo guard is active — saving validates cleanly without creating or
                      modifying <code className="font-mono">config/secrets.json</code> on disk.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="liquid-glass-subtle flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 text-xs ink-2">
                  <KeyRound className="w-4 h-4 shrink-0 mt-0.5 ink-3" />
                  <p className="leading-relaxed">
                    Keys are write-only and saved to <code className="font-mono">secrets.json</code>{' '}
                    (<code className="font-mono">0600</code>). Keys provided via{' '}
                    <code className="font-mono">.env</code> always take precedence and appear locked.
                  </p>
                </div>
              )}

              {activeGroups.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between px-0.5">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                      Configured in Your Stack ({activeGroups.length})
                    </h3>
                  </div>
                  <div className="space-y-2.5">
                    {activeGroups.map(({ group }) => renderGroupCard(group, true))}
                  </div>
                </section>
              )}

              {otherGroups.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center gap-3 px-0.5">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider ink-3 shrink-0">
                      Other Supported Integrations ({otherGroups.length})
                    </h3>
                    <div className="h-px flex-1 bg-white/[0.08]" />
                  </div>
                  <div className="space-y-2.5">
                    {otherGroups.map(({ group }) => renderGroupCard(group, false))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>

        {/* Sticky Integrations Action Footer */}
        {activeTab === 'integrations' && (
          <div className="shrink-0 border-t border-white/[0.08] px-4 sm:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1 text-xs">
              {saveError ? (
                <span className="pill-err inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{saveError}</span>
                </span>
              ) : saveFeedback ? (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                    saveFeedback.demoMode ? 'badge-sky' : 'pill-ok'
                  }`}
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{saveFeedback.message}</span>
                </span>
              ) : (
                <span className="ink-3">
                  {config.readOnly
                    ? 'Secrets are read-only in this environment.'
                    : dirtyCount > 0
                      ? `${dirtyCount} pending ${dirtyCount === 1 ? 'change' : 'changes'} ready to sync`
                      : 'Only edited or cleared keys are transmitted on save.'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {dirtyCount > 0 && !saving && (
                <button
                  type="button"
                  onClick={handleDiscard}
                  className="surface-chip rounded-full px-3 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
                >
                  Discard
                </button>
              )}
              <button
                type="button"
                disabled={config.readOnly || saving || dirtyCount === 0}
                onClick={() => void handleSave()}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold ink-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${saving ? 'animate-spin' : ''}`} />
                {saving ? 'Saving & Syncing...' : 'Save & Sync Telemetry'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};
