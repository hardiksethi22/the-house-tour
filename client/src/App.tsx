import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildAutoDiscoveredApps } from '../../shared/autoApps';
import { PAGE_TITLES, parsePageFromHash, type NavPage } from './app/navigation';
import type {
  AuditRunRequest,
  AuditRunResult,
  DiagnosticCategory,
  DiagnosticsReport,
  OverviewPayload,
  SanitizedHomelabConfig,
  SanitizedServerConfig,
} from '../../shared/types';
import { LiveAppIconsProvider } from './components/AppIcon';
import { buildPinHeaders, clearStoredPin, usePinPrompt } from './components/PinPromptModal';
import { AppsAndInsights } from './components/AppsAndInsights';
import { CommandPalette } from './components/CommandPalette';
import { CozyBackdrop, normalizeBackdropTheme } from './components/CozyBackdrop';
import { DemoTourGuide, TOUR_STEPS, type TourStep } from './components/DemoTourGuide';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { StreamState } from './components/FreshnessIndicator';
import { LeftNavRail, WORKSPACE_NAV_ITEMS } from './components/LeftNavRail';
import { LoginScreen } from './components/LoginScreen';
import { MobileBottomNav } from './components/MobileBottomNav';
import { MobileMoreSheet } from './components/MobileMoreSheet';
import { OverviewClusterStrip } from './components/OverviewInsights';
import { OverviewLaunchBoard } from './components/OverviewLaunchBoard';
import { OverviewWidgets } from './components/OverviewWidgets';
import { ServerCard } from './components/ServerCard';
import {
  SettingsModal,
  type AppearanceSettings,
  type SaveSecretsResult,
  type SettingsTab,
} from './components/SettingsModal';
import type { TailmeshViewMode } from './components/tailmesh/TailmeshView';
import { WorkspaceDrawer, type DrawerTab } from './components/WorkspaceDrawer';
import { WorkspaceTopbar, type DoctorAlertTone } from './components/WorkspaceTopbar';
import { ClipboardToastHost } from './components/ClipboardToastHost';
import { getSecretKeyForInsightType } from './utils/integrations';
import { PrivacyProvider, usePrivacy } from './utils/privacy';
import { buildStaticDemoAuditLatest, buildStaticDemoOverview, STATIC_DEMO_CONFIG } from './utils/staticDemo';

// Secondary views (and their heavy dependencies such as @xyflow/react) are split
// out of the entry chunk so the Overview dashboard loads and parses less JavaScript.
const SecurityAuditView = React.lazy(() =>
  import('./components/audit/SecurityAuditView').then((m) => ({ default: m.SecurityAuditView })),
);
const DiagnosticsDrawer = React.lazy(() =>
  import('./components/DiagnosticsDrawer').then((m) => ({ default: m.DiagnosticsDrawer })),
);
const FileExplorer = React.lazy(() =>
  import('./components/FileExplorer').then((m) => ({ default: m.FileExplorer })),
);
const FlowTopology = React.lazy(() =>
  import('./components/FlowTopology').then((m) => ({ default: m.FlowTopology })),
);
const GoblinDiagramModal = React.lazy(() =>
  import('./components/GoblinDiagramModal').then((m) => ({ default: m.GoblinDiagramModal })),
);
const JobsView = React.lazy(() =>
  import('./components/jobs/JobsView').then((m) => ({ default: m.JobsView })),
);
const ServersAndDisks = React.lazy(() =>
  import('./components/ServersAndDisks').then((m) => ({ default: m.ServersAndDisks })),
);
const TailmeshView = React.lazy(() =>
  import('./components/tailmesh/TailmeshView').then((m) => ({ default: m.TailmeshView })),
);

const PageLoading: React.FC = () => (
  <div role="status" className="liquid-glass rounded-2xl px-4 py-6 text-center text-xs ink-3">
    Loading view…
  </div>
);

/** Mounts a lazily loaded overlay on first open and keeps it mounted so close animations still run. */
function useMountOnFirstOpen(open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return mounted;
}


const APPEARANCE_STORAGE_KEY = 'homelab_appearance_v1';
const LEFT_COLLAPSED_KEY = 'homelab_left_collapsed';
const DEMO_CONTAINER_STATES_KEY = 'homelab_demo_container_states_v1';

interface DemoContainerOverride {
  state: 'running' | 'exited';
  status: string;
}

type DemoContainerOverrideMap = Record<string, DemoContainerOverride>;

function demoContainerKey(serverId: string, containerName: string): string {
  return `${serverId}:${containerName.toLowerCase()}`;
}

function loadDemoContainerOverrides(): DemoContainerOverrideMap {
  try {
    const raw = sessionStorage.getItem(DEMO_CONTAINER_STATES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: DemoContainerOverrideMap = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        val &&
        typeof val === 'object' &&
        ((val as DemoContainerOverride).state === 'running' ||
          (val as DemoContainerOverride).state === 'exited') &&
        typeof (val as DemoContainerOverride).status === 'string'
      ) {
        out[key] = {
          state: (val as DemoContainerOverride).state,
          status: (val as DemoContainerOverride).status,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveDemoContainerOverrides(overrides: DemoContainerOverrideMap): void {
  try {
    sessionStorage.setItem(DEMO_CONTAINER_STATES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore
  }
}

function applyDemoContainerOverrides(
  base: OverviewPayload,
  cfg: SanitizedHomelabConfig,
  overrides: DemoContainerOverrideMap,
): OverviewPayload {
  if (Object.keys(overrides).length === 0) return base;

  const containers = base.containers.map((c) => {
    const override = overrides[demoContainerKey(c.serverId, c.name)];
    if (!override) return c;
    const nextHealth: OverviewPayload['containers'][number]['health'] =
      override.state === 'exited' ? 'none' : c.health === 'none' ? 'healthy' : c.health;
    return {
      ...c,
      state: override.state,
      status: override.status,
      health: nextHealth,
      cpuPercent: override.state === 'exited' ? 0 : c.cpuPercent,
    };
  });

  const hosts = { ...base.hosts };
  for (const srv of cfg.servers) {
    const host = hosts[srv.id];
    if (!host) continue;
    const srvContainers = containers.filter((c) => c.serverId === srv.id);
    hosts[srv.id] = {
      ...host,
      containersRunning: srvContainers.filter((c) => c.state === 'running').length,
      containersTotal: srvContainers.length,
    };
  }

  const appHealth = { ...base.appHealth };
  const appInsights = { ...base.appInsights };
  const allApps = [...cfg.apps, ...(base.discoveredApps || [])];
  for (const app of allApps) {
    if (!app.containerName) continue;
    const override = overrides[demoContainerKey(app.serverId, app.containerName)];
    if (!override || override.state !== 'exited') continue;
    appHealth[app.id] = {
      ...(appHealth[app.id] || { appId: app.id, checkedAt: base.timestamp }),
      state: 'offline',
      reachable: false,
      statusCode: undefined,
      latencyMs: undefined,
      reason: 'Container stopped (demo)',
      checkedAt: base.timestamp,
    };
    if (appInsights[app.id]) {
      appInsights[app.id] = {
        ...appInsights[app.id],
        status: 'offline',
        summary: 'Container stopped (simulated)',
        metrics: [],
        updatedAt: base.timestamp,
      };
    }
  }

  return { ...base, containers, hosts, appHealth, appInsights };
}

const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'graphite',
  backdropDim: 0,
  flowSpeedSec: 2.0,
  refreshIntervalSec: 15,
  compactCards: false,
  showMascots: true,
};

function loadSavedAppearance(): AppearanceSettings {
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
      return {
        ...DEFAULT_APPEARANCE,
        ...parsed,
        theme: normalizeBackdropTheme(parsed.theme),
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_APPEARANCE;
}


const THEME_META_COLORS: Record<'graphite' | 'obsidian' | 'warm-charcoal' | 'white', string> = {
  graphite: '#08090c',
  obsidian: '#030305',
  'warm-charcoal': '#0c0b0a',
  white: '#f3f6fb',
};
const IS_BUILD_STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true';
const TOUR_DISMISSED_KEY = 'homelab_tour_dismissed_v1';

function isUrlDemoRequested(): boolean {
  if (IS_BUILD_STATIC_DEMO) return true;
  try {
    const val = new URLSearchParams(window.location.search).get('demo');
    return val === '1' || val === 'true';
  } catch {
    return false;
  }
}

function isUrlTourRequested(): boolean {
  if (IS_BUILD_STATIC_DEMO) return true;
  try {
    const val = new URLSearchParams(window.location.search).get('tour');
    return val === '1' || val === 'true';
  } catch {
    return false;
  }
}

interface WorkspaceShellProps {
  config: SanitizedHomelabConfig;
  overview: OverviewPayload | null;
  cpuHistory: Record<string, number[]>;
  latencyHistory: Record<string, number[]>;
  loadError: string | null;
  staticDemo: boolean;
  refreshing: boolean;
  lastUpdatedAt: number | null;
  streamState: StreamState;
  appearance: AppearanceSettings;
  setAppearance: React.Dispatch<React.SetStateAction<AppearanceSettings>>;
  onRefresh: () => Promise<void>;
  onToggleDemoMode: () => Promise<void>;
  onCheckUpdates: () => Promise<void>;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
  onControlContainers?: (
    targets: Array<{ serverId: string; containerName: string }>,
    action: 'stop' | 'start' | 'restart',
  ) => Promise<void>;
  onSaveSecrets: (updates: Record<string, string>) => Promise<SaveSecretsResult>;
  onLogout?: () => Promise<void>;
  onRequestPin?: (reason?: string) => Promise<string | null>;
}

const WorkspaceShell: React.FC<WorkspaceShellProps> = ({
  config,
  overview,
  cpuHistory,
  latencyHistory,
  loadError,
  staticDemo,
  refreshing,
  lastUpdatedAt,
  streamState,
  appearance,
  setAppearance,
  onRefresh,
  onToggleDemoMode,
  onCheckUpdates,
  onControlStack,
  onControlContainers,
  onSaveSecrets,
  onLogout,
  onRequestPin,
}) => {
  const privacy = usePrivacy();

  const [page, setPage] = useState<NavPage>(parsePageFromHash);
  const [appsHostFilter, setAppsHostFilter] = useState<string | null>(null);
  const [serversHostFilter, setServersHostFilter] = useState<string | null>(null);
  const [jobsHostFilter, setJobsHostFilter] = useState<string | null>(null);
  const [serversSectionTab, setServersSectionTab] = useState<'nodes' | 'containers'>('nodes');
  const [filesTarget, setFilesTarget] = useState<{
    serverId: string;
    path?: string;
    nonce: number;
  }>(() => ({
    serverId: config.servers[0]?.id || '',
    nonce: 0,
  }));
  const [activeFlowId, setActiveFlowId] = useState<string>(() => config.flows[0]?.id || '');
  const [favoriteAppIds, setFavoriteAppIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('homelab_favorites_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      // ignore
    }
    return [];
  });
  const toggleFavoriteApp = useCallback((appId: string) => {
    setFavoriteAppIds((cur) => {
      const next = cur.includes(appId) ? cur.filter((id) => id !== appId) : [...cur, appId];
      try {
        localStorage.setItem('homelab_favorites_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [highlightSecretKey, setHighlightSecretKey] = useState<string | null>(null);
  const [goblinOpen, setGoblinOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const doctorMounted = useMountOnFirstOpen(doctorOpen);
  const [doctorCategory, setDoctorCategory] = useState<DiagnosticCategory | 'all'>('all');
  const [doctorServerId, setDoctorServerId] = useState<string | null>(null);
  const [doctorReport, setDoctorReport] = useState<DiagnosticsReport | null>(null);
  const [tourMinimized, setTourMinimized] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const openDoctor = useCallback(
    (category: DiagnosticCategory | 'all' = 'all', serverId: string | null = null) => {
      setDoctorCategory(category);
      setDoctorServerId(serverId);
      setDoctorOpen(true);
    },
    [],
  );
  const [leftCollapsed, setLeftCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(LEFT_COLLAPSED_KEY);
      return saved === 'true';
    } catch {
      return false;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);

  const mainRef = useRef<HTMLElement | null>(null);
  const [tabs, setTabs] = useState<DrawerTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Tailmesh & Security Audit Workspace Sync
  const [tailmeshViewMode, setTailmeshViewMode] = useState<TailmeshViewMode>('graph');
  const [auditNodeFilter, setAuditNodeFilter] = useState<string | null>(null);
  const [tailmeshFocusNode, setTailmeshFocusNode] = useState<string | null>(null);
  const [auditCriticalCount, setAuditCriticalCount] = useState(0);
  const [auditWarningCount, setAuditWarningCount] = useState(0);
  const [pendingAuditRun, setPendingAuditRun] = useState(false);

  const auditRunRef = useRef<((req?: AuditRunRequest) => Promise<void>) | null>(null);
  const [tourOpen, setTourOpen] = useState<boolean>(() => {
    if (!isUrlTourRequested()) return false;
    try {
      return sessionStorage.getItem(TOUR_DISMISSED_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const [tourStep, setTourStep] = useState(0);

  const configRef = useRef(config);
  configRef.current = config;
  const demoModeFlag = config.demoMode;
  useEffect(() => {
    if (staticDemo) {
      const counts = buildStaticDemoAuditLatest(configRef.current).counts;
      setAuditCriticalCount(counts.crit);
      setAuditWarningCount(counts.warn);
      return;
    }
    const qs = demoModeFlag ? '?demo=1' : '';
    void fetch(`/api/audit${qs}`)
      .then((r) => (r.ok ? (r.json() as Promise<AuditRunResult | null>) : null))
      .then((data) => {
        if (data?.counts) {
          setAuditCriticalCount(data.counts.crit);
          setAuditWarningCount(data.counts.warn);
        }
      })
      .catch(() => {});
  }, [demoModeFlag, staticDemo]);

  const handleAuditUpdated = useCallback((res: AuditRunResult | null) => {
    setAuditCriticalCount(res?.counts.crit ?? 0);
    setAuditWarningCount(res?.counts.warn ?? 0);
  }, []);

  useEffect(() => {
    if (page === 'audit' && pendingAuditRun && auditRunRef.current) {
      setPendingAuditRun(false);
      void auditRunRef.current();
    }
  }, [page, pendingAuditRun]);

  const navigate = useCallback((nextPage: NavPage) => {
    setPage(nextPage);
    setMoreSheetOpen(false);
    setMobileNavOpen(false);
    const targetHash = `#${nextPage}`;
    if (window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash);
    }
  }, []);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [page]);

  useEffect(() => {
    const brandDisplay = privacy.enabled
      ? privacy.redactBrandName(config.brand.name)
      : config.brand.name;
    document.title = `${brandDisplay} — ${PAGE_TITLES[page]}`;
  }, [privacy, config.brand.name, page]);

  useEffect(() => {
    const onHashChange = () => setPage(parsePageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!filesTarget.serverId && config.servers[0]?.id) {
      setFilesTarget((cur) => ({ ...cur, serverId: config.servers[0].id }));
    }
    if (!activeFlowId && config.flows[0]?.id) {
      setActiveFlowId(config.flows[0].id);
    }
  }, [config, filesTarget.serverId, activeFlowId]);

  useEffect(() => {
    try {
      localStorage.setItem(LEFT_COLLAPSED_KEY, String(leftCollapsed));
    } catch {
      // ignore
    }
  }, [leftCollapsed]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.closest('.xterm'));

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((p) => !p);
      } else if (e.key === '/' && !inInput) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openTerminal = useCallback(
    (server: SanitizedServerConfig) => {
      if (config.readOnly) return;
      const tabId = `ssh-${server.id}-${Date.now()}`;
      setTabs((prev) => [
        ...prev,
        {
          id: tabId,
          kind: 'ssh',
          serverId: server.id,
          serverName: server.name,
          sshTarget: server.sshTarget,
        },
      ]);
      setActiveTabId(tabId);
      setDrawerOpen(false);
      navigate('terminals');
    },
    [config.readOnly, navigate],
  );

  const openLogs = useCallback(
    (serverId: string, containerName: string) => {
      const tabId = `logs-${serverId}-${containerName}`;
      setTabs((prev) => {
        if (prev.some((t) => t.id === tabId)) return prev;
        return [...prev, { id: tabId, kind: 'logs', serverId, containerName }];
      });
      setActiveTabId(tabId);
      if (page !== 'terminals') setDrawerOpen(true);
    },
    [page],
  );

  const openMultipleLogs = useCallback(
    (targets: Array<{ serverId: string; containerName: string }>) => {
      if (targets.length === 0) return;
      setTabs((prev) => {
        const next = [...prev];
        for (const t of targets) {
          const tabId = `logs-${t.serverId}-${t.containerName}`;
          if (!next.some((item) => item.id === tabId)) {
            next.push({ id: tabId, kind: 'logs', serverId: t.serverId, containerName: t.containerName });
          }
        }
        return next;
      });
      const last = targets[targets.length - 1];
      setActiveTabId(`logs-${last.serverId}-${last.containerName}`);
      if (page !== 'terminals') setDrawerOpen(true);
    },
    [page],
  );

  const closeTab = useCallback((id: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      setActiveTabId((cur) => (cur === id ? next[next.length - 1]?.id ?? null : cur));
      if (next.length === 0) setDrawerOpen(false);
      return next;
    });
  }, []);

  const openFlow = useCallback(
    (flowId: string) => {
      setActiveFlowId(flowId);
      navigate('flows');
    },
    [navigate],
  );

  const openFiles = useCallback(
    (serverId: string, initialPath = '~') => {
      setFilesTarget((prev) => ({
        serverId,
        path: initialPath,
        nonce: prev.nonce + 1,
      }));
      navigate('files');
    },
    [navigate],
  );

  const viewSecurityFindings = useCallback(
    (nodeId?: string) => {
      setAuditNodeFilter(nodeId ?? null);
      navigate('audit');
    },
    [navigate],
  );

  // A host deep link filters the audit once; leaving the page consumes it.
  useEffect(() => {
    if (page !== 'audit') setAuditNodeFilter(null);
  }, [page]);

  const showInTailmesh = useCallback(
    (serverId: string) => {
      setTailmeshFocusNode(serverId);
      setTailmeshViewMode('graph');
      navigate('tailmesh');
    },
    [navigate],
  );
  const clearTailmeshFocus = useCallback(() => setTailmeshFocusNode(null), []);

  const handleBrandIconClick = useCallback(() => {
    navigate('overview');
  }, [navigate]);

  const openSettings = useCallback((tab: SettingsTab = 'appearance', secretKey?: string | null) => {
    setSettingsTab(tab);
    setHighlightSecretKey(secretKey ?? null);
    setSettingsOpen(true);
  }, []);

  const handleSelectTourStep = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, idx));
      const step = TOUR_STEPS[clamped];
      setTourStep(clamped);
      setTourOpen(true);
      try {
        sessionStorage.removeItem(TOUR_DISMISSED_KEY);
      } catch {
        // ignore
      }
      if (step) {
        navigate(step.page);
      }
    },
    [navigate],
  );

  const handleCloseTour = useCallback(() => {
    setTourOpen(false);
    try {
      sessionStorage.setItem(TOUR_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  const handleTourTryAction = useCallback(
    (actionId: NonNullable<TourStep['tryActionId']>) => {
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setTourMinimized(true);
      }
      if (actionId === 'open-command-palette') {
        setPaletteOpen(true);
      } else if (actionId === 'open-tailmesh-matrix') {
        setTailmeshViewMode('matrix');
        navigate('tailmesh');
      } else if (actionId === 'run-audit') {
        if (page === 'audit' && auditRunRef.current) {
          void auditRunRef.current();
        } else {
          setPendingAuditRun(true);
          navigate('audit');
        }
      } else if (actionId === 'open-containers') {
        setServersSectionTab('containers');
        navigate('servers');
      } else if (actionId === 'open-demo-shell') {
        const target = config.servers.find((s) => s.sshEnabled) || config.servers[0];
        if (target) openTerminal(target);
      } else if (actionId === 'toggle-privacy') {
        privacy.toggle();
      }
    },
    [config.servers, navigate, openTerminal, page, privacy],
  );

  const hosts = overview?.hosts || {};
  const containers = overview?.containers || [];
  const appHealth = overview?.appHealth || {};
  const appInsights = overview?.appInsights || {};
  const discoveredApps = useMemo(() => {
    if (overview?.discoveredApps) return overview.discoveredApps;
    return buildAutoDiscoveredApps(config.apps, containers, config.servers, {
      selfPort:
        typeof window !== 'undefined' && window.location.port !== '5173'
          ? window.location.port
          : undefined,
    });
  }, [overview?.discoveredApps, config.apps, containers, config.servers]);
  const combinedApps = useMemo(() => [...config.apps, ...discoveredApps], [config.apps, discoveredApps]);
  const knownAppIds = useMemo(() => new Set(combinedApps.map((a) => a.id)), [combinedApps]);
  const iconVersions = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const c of containers) {
      byKey.set(`${c.serverId}:${c.name.trim().toLowerCase()}`, c.state);
    }
    const versions: Record<string, string> = {};
    for (const app of combinedApps) {
      if (!app.containerName) continue;
      const st = byKey.get(`${app.serverId}:${app.containerName.trim().toLowerCase()}`);
      if (st) versions[app.id] = st;
    }
    return versions;
  }, [combinedApps, containers]);
  const upgradesCount = containers.filter((c) => c.imageUpdate?.status === 'update-available').length;

  const serverGridCols =
    config.servers.length === 1
      ? 'grid-cols-1 max-w-xl'
      : config.servers.length === 2 || config.servers.length === 4
        ? 'grid-cols-1 @lg:grid-cols-2'
        : config.servers.length === 3
          ? 'grid-cols-1 @[45rem]:grid-cols-3'
          : 'grid-cols-1 @lg:grid-cols-2 @[51.25rem]:grid-cols-3';

  const isDrawerHostedActive =
    page === 'audit' || page === 'flows' || page === 'jobs' || page === 'files' || page === 'terminals';

  const bottomPaddingClass =
    page === 'terminals'
      ? 'pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:pb-6'
      : tabs.length === 0
        ? tourOpen
          ? 'pb-[calc(9.25rem+env(safe-area-inset-bottom,0px))] lg:pb-6'
          : 'pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] lg:pb-6'
        : drawerOpen
          ? 'pb-[calc(18rem+env(safe-area-inset-bottom,0px))] lg:pb-4'
          : 'pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] lg:pb-4';

  const brandDisplayName = privacy.redactBrandName(config.brand.name);
  const doctorAlertTone: DoctorAlertTone =
    doctorReport && doctorReport.counts.fail > 0
      ? 'fail'
      : doctorReport && doctorReport.counts.warn > 0
        ? 'warn'
        : 'none';

  const handleTourButton = () => {
    if (tourOpen) {
      if (typeof window !== 'undefined' && window.innerWidth < 768 && tourMinimized) {
        setTourMinimized(false);
      } else {
        handleCloseTour();
      }
    } else {
      setTourMinimized(false);
      handleSelectTourStep(tourStep);
    }
  };

  return (
    <LiveAppIconsProvider
      enabled={!staticDemo && !config.demoMode}
      knownAppIds={knownAppIds}
      iconVersions={iconVersions}
    >
    <div className="h-dvh overflow-hidden ink-1 flex flex-col lg:flex-row">
      <CozyBackdrop theme={appearance.theme} />

      {/* Left Navigation Dock */}
      <LeftNavRail
        brand={config.brand}
        demoMode={config.demoMode}
        staticDemo={staticDemo}
        readOnly={config.readOnly}
        upgradesCount={upgradesCount}
        tabsCount={tabs.length}
        auditCriticalCount={auditCriticalCount}
        activePage={page}
        collapsed={leftCollapsed}
        mobileOpen={mobileNavOpen}
        lastUpdatedAt={lastUpdatedAt}
        streamState={streamState}
        staleAfterSec={Math.max(30, appearance.refreshIntervalSec * 3)}
        onCloseMobile={() => setMobileNavOpen(false)}
        onToggleCollapse={() => setLeftCollapsed((c) => !c)}
        onNavigate={navigate}
        onToggleDemoMode={() => void onToggleDemoMode()}
        onBrandClick={handleBrandIconClick}
        onOpenGoblin={() => setGoblinOpen(true)}
      />

      {/* Center Fluid Workspace */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <WorkspaceTopbar
          page={page}
          brandDisplayName={brandDisplayName}
          demoMode={config.demoMode}
          readOnly={config.readOnly}
          isDrawerHostedActive={isDrawerHostedActive}
          showTour={staticDemo || config.demoMode}
          tourOpen={tourOpen}
          tourStep={tourStep}
          tourStepCount={TOUR_STEPS.length}
          doctorAlertTone={doctorAlertTone}
          refreshing={refreshing}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onBrandClick={handleBrandIconClick}
          onTourButton={handleTourButton}
          onOpenDoctor={() => openDoctor('all', null)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenSettings={() => openSettings('appearance')}
          onRefresh={() => void onRefresh()}
          onLogout={config.authMode === 'password' && onLogout ? () => void onLogout() : undefined}
        />

        {/* Scrollable Workspace Content */}
        <main
          ref={mainRef}
          className={`scroll-pane flex-1 min-h-0 overflow-y-auto overflow-x-clip px-3.5 sm:px-6 space-y-5 sm:space-y-6 ${
            page === 'terminals'
              ? 'pt-3 sm:pt-5 pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:pb-4'
              : `pt-3.5 sm:pt-6 ${bottomPaddingClass}`
          }`}
        >
          {loadError && (
            <div className="pill-err rounded-2xl border px-4 py-2.5 text-xs">
              {loadError}
            </div>
          )}

          <ErrorBoundary key={page} scope={WORKSPACE_NAV_ITEMS.find((item) => item.id === page)?.label ?? 'This view'}>
            <React.Suspense fallback={<PageLoading />}>
              <div key={page} className="animate-panel-in space-y-6">
                {/* PAGE: OVERVIEW */}
                {page === 'overview' && (
                  <>
                    <OverviewClusterStrip
                      servers={config.servers}
                      hosts={hosts}
                      containers={containers}
                      apps={combinedApps}
                      appHealth={appHealth}
                      tailscalePeers={overview?.tailscalePeers}
                      auditCriticalCount={auditCriticalCount}
                      auditWarningCount={auditWarningCount}
                      onNavigateServers={(serverId) => {
                        setServersHostFilter(serverId ?? null);
                        setServersSectionTab('nodes');
                        navigate('servers');
                      }}
                      onInspectUpdates={() => {
                        setServersSectionTab('containers');
                        navigate('servers');
                      }}
                      onNavigateApps={() => navigate('apps')}
                      onNavigateAudit={() => navigate('audit')}
                      onOpenTailmesh={() => navigate('tailmesh')}
                    />

                    <OverviewLaunchBoard
                      apps={combinedApps}
                      hosts={hosts}
                      containers={containers}
                      appHealth={appHealth}
                      appInsights={appInsights}
                      favoriteIds={favoriteAppIds}
                      onToggleFavorite={toggleFavoriteApp}
                      readOnly={config.readOnly}
                      onNavigateApps={() => navigate('apps')}
                      onOpenLogs={openLogs}
                      onControlStack={onControlStack}
                    />

                    <OverviewWidgets
                      servers={config.servers}
                      hosts={hosts}
                      containers={containers}
                      apps={combinedApps}
                      appHealth={appHealth}
                      appInsights={appInsights}
                      cpuHistory={cpuHistory}
                      adguard={overview?.adguard}
                      syncthing={overview?.syncthing}
                      demoMode={config.demoMode}
                      staticMode={staticDemo}
                      onOpenLogs={openLogs}
                      onNavigateJobs={() => {
                        setJobsHostFilter(null);
                        navigate('jobs');
                      }}
                      onNavigateServers={() => {
                        setServersSectionTab('nodes');
                        navigate('servers');
                      }}
                    />

                    <section className="@container">
                      <div className={`grid gap-4 ${serverGridCols}`}>
                        {config.servers.map((server) => (
                          <ServerCard
                            key={server.id}
                            server={server}
                            telemetry={hosts[server.id]}
                            cpuHistory={cpuHistory[server.id] || []}
                            showMascots={appearance.showMascots}
                            compact={appearance.compactCards}
                            readOnly={config.readOnly}
                            hostFsPrefix={config.hostFsPrefix}
                            onOpenTerminal={openTerminal}
                            onBrowseFiles={(srv) => openFiles(srv.id)}
                            onInspectDisks={(id) => {
                              setServersHostFilter(id);
                              setServersSectionTab('nodes');
                              navigate('servers');
                            }}
                            onOpenJobs={(id) => {
                              setJobsHostFilter(id);
                              navigate('jobs');
                            }}
                            onDiagnoseHost={(id) => openDoctor('all', id)}
                            onViewSecurityFindings={viewSecurityFindings}
                            onShowInTailmesh={showInTailmesh}
                          />
                        ))}
                      </div>
                    </section>
                  </>
                )}

                {/* PAGE: APPS & INSIGHTS */}
                {page === 'apps' && (
                  <AppsAndInsights
                    apps={config.apps}
                    discoveredApps={discoveredApps}
                    servers={config.servers}
                    hosts={hosts}
                    containers={containers}
                    appHealth={appHealth}
                    appInsights={appInsights}
                    selectedHostFilter={appsHostFilter}
                    searchQuery={searchQuery}
                    compact={appearance.compactCards}
                    readOnly={config.readOnly}
                    onSelectHostFilter={setAppsHostFilter}
                    onSearchChange={setSearchQuery}
                    onOpenLogs={openLogs}
                    onOpenMultipleLogs={openMultipleLogs}
                    onControlStack={onControlStack}
                    onControlContainers={onControlContainers}
                    latencyHistory={latencyHistory}
                    favoriteIds={favoriteAppIds}
                    onToggleFavorite={toggleFavoriteApp}
                    onConfigureSecret={(insightType) =>
                      openSettings('integrations', getSecretKeyForInsightType(insightType) ?? null)
                    }
                  />
                )}

                {/* PAGE: FLOWS */}
                {page === 'flows' && (
                  <FlowTopology
                    flows={config.flows}
                    selectedFlowId={activeFlowId}
                    onSelectFlow={setActiveFlowId}
                    containers={containers}
                    appHealth={appHealth}
                    appInsights={appInsights}
                    hosts={hosts}
                    servers={config.servers}
                    readOnly={config.readOnly}
                    dozzleUrl={config.integrations.dozzleUrl}
                    onOpenLogs={openLogs}
                    onOpenTerminal={openTerminal}
                    onOpenGoblinEasterEgg={() => setGoblinOpen(true)}
                  />
                )}

                {/* PAGE: TAILMESH */}
                {page === 'tailmesh' && (
                  <TailmeshView
                    config={config}
                    demoMode={config.demoMode}
                    staticMode={staticDemo}
                    viewMode={tailmeshViewMode}
                    refreshIntervalMs={appearance.refreshIntervalSec * 1000}
                    overviewTimestamp={overview?.timestamp}
                    onChangeViewMode={setTailmeshViewMode}
                    focusNodeId={tailmeshFocusNode}
                    onFocusConsumed={clearTailmeshFocus}
                    onViewHost={(serverId) => {
                      setServersHostFilter(serverId);
                      setServersSectionTab('nodes');
                      navigate('servers');
                    }}
                    onViewSecurityFindings={viewSecurityFindings}
                    onOpenTerminal={openTerminal}
                  />
                )}

                {/* PAGE: SECURITY AUDIT */}
                {page === 'audit' && (
                  <SecurityAuditView
                    config={config}
                    demoMode={config.demoMode}
                    staticMode={staticDemo}
                    initialNodeFilter={auditNodeFilter}
                    onAuditUpdated={handleAuditUpdated}
                    runTriggerRef={auditRunRef}
                  />
                )}

                {/* PAGE: SERVERS & DISKS */}
                {page === 'servers' && (
                  <ServersAndDisks
                    servers={config.servers}
                    hosts={hosts}
                    containers={containers}
                    apps={combinedApps}
                    selectedHostFilter={serversHostFilter}
                    activeTab={serversSectionTab}
                    readOnly={config.readOnly}
                    staticMode={staticDemo}
                    hostFsPrefix={config.hostFsPrefix}
                    onChangeTab={setServersSectionTab}
                    dozzleUrl={config.integrations.dozzleUrl}
                    wudUrl={config.integrations.wudUrl}
                    onSelectHostFilter={setServersHostFilter}
                    onOpenLogs={openLogs}
                    onOpenTerminal={openTerminal}
                    onBrowseFiles={(serverId, path) => openFiles(serverId, path)}
                    onCheckUpdates={onCheckUpdates}
                    onControlStack={onControlStack}
                    onControlContainers={onControlContainers}
                    onDiagnoseHost={(id) => openDoctor('all', id)}
                    onViewSecurityFindings={viewSecurityFindings}
                    onShowInTailmesh={showInTailmesh}
                  />
                )}

                {/* PAGE: JOBS */}
                {page === 'jobs' && (
                  <JobsView
                    servers={config.servers}
                    initialHostFilter={jobsHostFilter}
                    demoMode={config.demoMode}
                    staticMode={staticDemo}
                    readOnly={config.readOnly}
                    pinRequired={config.terminalPinRequired}
                    onRequestPin={onRequestPin}
                  />
                )}

                {/* PAGE: FILES */}
                {page === 'files' && (
                  <FileExplorer
                    servers={config.servers}
                    hosts={hosts}
                    selectedServerId={filesTarget.serverId || config.servers[0]?.id || ''}
                    initialPath={filesTarget.path || '~'}
                    navigationNonce={filesTarget.nonce}
                    pinRequired={config.terminalPinRequired}
                    demoMode={config.demoMode}
                    staticMode={staticDemo}
                    readOnly={config.readOnly}
                    hostFsPrefix={config.hostFsPrefix}
                    onSelectServer={(serverId) =>
                      setFilesTarget((prev) => ({ serverId, path: '~', nonce: prev.nonce + 1 }))
                    }
                  />
                )}

                {/* PAGE: TERMINALS / LOGS */}
                {page === 'terminals' && (
                  <WorkspaceDrawer
                    tabs={tabs}
                    activeTabId={activeTabId}
                    open={true}
                    fullPage={true}
                    readOnly={config.readOnly}
                    staticMode={staticDemo}
                    servers={config.servers}
                    hosts={hosts}
                    pinRequired={config.terminalPinRequired}
                    dozzleUrl={config.integrations.dozzleUrl}
                    onSelectTab={setActiveTabId}
                    onCloseTab={closeTab}
                    onToggleOpen={() => {}}
                    onOpenTerminal={openTerminal}
                  />
                )}
              </div>
            </React.Suspense>
          </ErrorBoundary>
        </main>

        {page !== 'terminals' && (
          <WorkspaceDrawer
            tabs={tabs}
            activeTabId={activeTabId}
            open={drawerOpen}
            embeddedDocked={true}
            readOnly={config.readOnly}
            staticMode={staticDemo}
            servers={config.servers}
            hosts={hosts}
            pinRequired={config.terminalPinRequired}
            dozzleUrl={config.integrations.dozzleUrl}
            onSelectTab={setActiveTabId}
            onCloseTab={closeTab}
            onToggleOpen={() => setDrawerOpen((o) => !o)}
            onOpenTerminal={openTerminal}
          />
        )}
      </div>

      {/* Mobile Bottom Navigation Bar (4 destinations + More sheet) */}
      <MobileBottomNav
        page={page}
        moreSheetOpen={moreSheetOpen}
        isDrawerHostedActive={isDrawerHostedActive}
        upgradesCount={upgradesCount}
        auditCriticalCount={auditCriticalCount}
        tabsCount={tabs.length}
        doctorAlertTone={doctorAlertTone}
        onNavigate={navigate}
        onOpenMore={() => setMoreSheetOpen(true)}
      />

      {/* Mobile More Action Sheet */}
      <MobileMoreSheet
        open={moreSheetOpen}
        activePage={page}
        readOnly={config.readOnly}
        demoMode={staticDemo || config.demoMode}
        privacyEnabled={privacy.enabled}
        auditCriticalCount={auditCriticalCount}
        tabsCount={tabs.length}
        refreshing={refreshing}
        doctorAlertTone={doctorAlertTone}
        showLogout={config.authMode === 'password' && Boolean(onLogout)}
        onClose={() => setMoreSheetOpen(false)}
        onNavigate={navigate}
        onOpenSettings={() => {
          setMoreSheetOpen(false);
          openSettings('appearance');
        }}
        onOpenDoctor={() => {
          setMoreSheetOpen(false);
          openDoctor('all', null);
        }}
        onRefresh={() => void onRefresh()}
        onOpenGoblin={() => {
          setMoreSheetOpen(false);
          setGoblinOpen(true);
        }}
        onTogglePrivacy={privacy.toggle}
        onLogout={onLogout ? () => void onLogout() : undefined}
      />

      {/* Unified Settings & Integrations Vault Modal */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        highlightSecretKey={highlightSecretKey}
        settings={appearance}
        config={config}
        appInsights={appInsights}
        staticDemo={staticDemo}
        onChangeAppearance={setAppearance}
        onResetAppearance={() => setAppearance(DEFAULT_APPEARANCE)}
        onSaveSecrets={onSaveSecrets}
        onClose={() => {
          setSettingsOpen(false);
          setHighlightSecretKey(null);
        }}
      />

      {/* Command Palette */}
      <CommandPalette
        open={paletteOpen}
        readOnly={config.readOnly}
        tailmeshHasPolicy={staticDemo || config.demoMode || Boolean(config.tailscale?.policyConfigured)}
        servers={config.servers}
        apps={combinedApps}
        containers={containers}
        flows={config.flows}
        integrations={config.integrations}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onOpenTailmeshMatrix={() => {
          setTailmeshViewMode('matrix');
          navigate('tailmesh');
        }}
        onRunFullAudit={() => {
          if (page === 'audit' && auditRunRef.current) {
            void auditRunRef.current();
          } else {
            setPendingAuditRun(true);
            navigate('audit');
          }
        }}
        onOpenIntegrations={() => openSettings('integrations')}
        onSelectTheme={(theme) => setAppearance((cur) => ({ ...cur, theme }))}
        onOpenFlow={openFlow}
        onOpenFiles={(srv) => openFiles(srv.id)}
        onOpenTerminal={openTerminal}
        onOpenLogs={openLogs}
        onStartTour={() => handleSelectTourStep(0)}
        onOpenGoblinEasterEgg={() => setGoblinOpen(true)}
      />

      {/* Easter Egg Blueprint */}
      {goblinOpen && (
        <React.Suspense fallback={null}>
          <GoblinDiagramModal
            open={goblinOpen}
            onClose={() => setGoblinOpen(false)}
            config={config}
            hosts={hosts}
            containers={containers}
            appHealth={appHealth}
          />
        </React.Suspense>
      )}

      {/* Interactive Feature Walkthrough (Static Demo / ?tour=1) */}
      <DemoTourGuide
        open={tourOpen}
        minimized={tourMinimized}
        hideMinimizedDock={Boolean(
          (page === 'terminals' && tabs.length > 0) || (page !== 'terminals' && drawerOpen && tabs.length > 0),
        )}
        stepIndex={tourStep}
        privacyEnabled={privacy.enabled}
        onSelectStep={handleSelectTourStep}
        onTryAction={handleTourTryAction}
        onToggleMinimize={() => setTourMinimized((m) => !m)}
        onClose={handleCloseTour}
      />

      {/* Cluster Doctor Diagnostics Drawer */}
      {doctorMounted && (
        <React.Suspense fallback={null}>
          <DiagnosticsDrawer
            open={doctorOpen}
            config={config}
            staticDemo={staticDemo}
            initialCategory={doctorCategory}
            initialServerId={doctorServerId}
            report={doctorReport}
            onReportChange={setDoctorReport}
            onClose={() => setDoctorOpen(false)}
          />
        </React.Suspense>
      )}
    </div>
    </LiveAppIconsProvider>
  );
};

export const App: React.FC = () => {
  const { requestPin, pinModal } = usePinPrompt();
  const demoContainerStatesRef = useRef<DemoContainerOverrideMap | null>(null);
  if (demoContainerStatesRef.current === null) {
    demoContainerStatesRef.current = loadDemoContainerOverrides();
  }
  const buildDemoOverviewWithOverrides = useCallback(
    () =>
      applyDemoContainerOverrides(
        buildStaticDemoOverview(STATIC_DEMO_CONFIG),
        STATIC_DEMO_CONFIG,
        demoContainerStatesRef.current || {},
      ),
    [],
  );
  const [config, setConfig] = useState<SanitizedHomelabConfig | null>(() =>
    IS_BUILD_STATIC_DEMO ? STATIC_DEMO_CONFIG : null,
  );
  const [overview, setOverview] = useState<OverviewPayload | null>(() =>
    IS_BUILD_STATIC_DEMO
      ? applyDemoContainerOverrides(
          buildStaticDemoOverview(STATIC_DEMO_CONFIG),
          STATIC_DEMO_CONFIG,
          demoContainerStatesRef.current || {},
        )
      : null,
  );
  const [cpuHistory, setCpuHistory] = useState<Record<string, number[]>>({});
  const [latencyHistory, setLatencyHistory] = useState<Record<string, number[]>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staticDemo, setStaticDemo] = useState<boolean>(() => IS_BUILD_STATIC_DEMO || isUrlDemoRequested());
  const [authRequired, setAuthRequired] = useState<{
    mode: 'proxy' | 'password';
    reason?: string;
  } | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [streamState, setStreamState] = useState<StreamState>(() =>
    IS_BUILD_STATIC_DEMO || isUrlDemoRequested() ? 'static' : 'connecting',
  );
  const authRequiredRef = useRef(false);
  authRequiredRef.current = authRequired !== null;

  const hasSavedAppearanceRef = useRef<boolean>((() => {
    try {
      return Boolean(localStorage.getItem(APPEARANCE_STORAGE_KEY));
    } catch {
      return false;
    }
  })());
  const [appearance, setAppearance] = useState<AppearanceSettings>(loadSavedAppearance);

  useEffect(() => {
    const root = document.documentElement;
    const normalized = normalizeBackdropTheme(appearance.theme);
    root.setAttribute('data-theme', normalized);
    root.style.setProperty('--bg-dim', String(appearance.backdropDim));
    root.style.setProperty('--flow-speed', `${appearance.flowSpeedSec}s`);
    const color = THEME_META_COLORS[normalized];
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', color);
    });
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
      } catch {
        // ignore
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [appearance]);

  const applyOverviewSnapshot = useCallback((data: OverviewPayload) => {
    setOverview(data);
    setLoadError(null);
    setLastUpdatedAt(Date.now());
    setCpuHistory((prev) => {
      const next: Record<string, number[]> = { ...prev };
      for (const [id, host] of Object.entries(data.hosts)) {
        const list = next[id] ? [...next[id], host.cpuPercent] : [host.cpuPercent];
        next[id] = list.slice(-24);
      }
      return next;
    });
    setLatencyHistory((prev) => {
      const next: Record<string, number[]> = { ...prev };
      for (const [id, status] of Object.entries(data.appHealth || {})) {
        if (typeof status.latencyMs === 'number' && Number.isFinite(status.latencyMs)) {
          const list = next[id] ? [...next[id], status.latencyMs] : [status.latencyMs];
          next[id] = list.slice(-24);
        }
      }
      return next;
    });
  }, []);

  const urlDemo = isUrlDemoRequested();
  const demoSuffix = urlDemo ? '?demo=1' : '';

  const fetchConfig = useCallback(async () => {
    if (IS_BUILD_STATIC_DEMO) {
      setStaticDemo(true);
      setConfig(STATIC_DEMO_CONFIG);
      applyOverviewSnapshot(buildDemoOverviewWithOverrides());
      return true;
    }
    try {
      const res = await fetch(`/api/config${demoSuffix}`);
      if (res.status === 401) {
        const body = (await res.json().catch(() => ({}))) as {
          authMode?: 'proxy' | 'password';
          error?: string;
        };
        setAuthRequired({
          mode: body.authMode || 'password',
          reason: body.error,
        });
        setConfig(null);
        return false;
      }
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok || !ctype.includes('application/json')) {
        if (urlDemo) {
          setStaticDemo(true);
          setConfig(STATIC_DEMO_CONFIG);
          applyOverviewSnapshot(buildDemoOverviewWithOverrides());
          return true;
        }
        throw new Error(`Failed to load config (${res.status})`);
      }

      const cfg = (await res.json()) as SanitizedHomelabConfig;
      setAuthRequired(null);
      setStaticDemo(false);
      setConfig(cfg);
      document.title = cfg.brand.subtitle ? `${cfg.brand.name} — ${cfg.brand.subtitle}` : cfg.brand.name;
      if (!hasSavedAppearanceRef.current) {
        hasSavedAppearanceRef.current = true;
        setAppearance((cur) => ({
          ...cur,
          theme: normalizeBackdropTheme(cfg.brand.defaultBackdrop),
          showMascots: cfg.brand.showMascots,
        }));
      }
      return true;
    } catch (err) {
      if (urlDemo) {
        setStaticDemo(true);
        setConfig(STATIC_DEMO_CONFIG);
        applyOverviewSnapshot(buildDemoOverviewWithOverrides());
        return true;
      }
      setLoadError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [demoSuffix, urlDemo, applyOverviewSnapshot, buildDemoOverviewWithOverrides]);

  const fetchOverview = useCallback(
    async (force = false) => {
      if (staticDemo) {
        applyOverviewSnapshot(buildDemoOverviewWithOverrides());
        return;
      }
      if (force) setRefreshing(true);
      try {
        const params = new URLSearchParams();
        if (force) params.set('refresh', '1');
        if (urlDemo) params.set('demo', '1');
        const qs = params.toString();
        const res = await fetch(`/api/overview${qs ? `?${qs}` : ''}`);
        if (res.status === 401) {
          const body = (await res.json().catch(() => ({}))) as {
            authMode?: 'proxy' | 'password';
            error?: string;
          };
          setAuthRequired({
            mode: body.authMode || 'password',
            reason: body.error,
          });
          return;
        }
        if (!res.ok) throw new Error(`Overview error (${res.status})`);
        const data = (await res.json()) as OverviewPayload;
        applyOverviewSnapshot(data);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (force) setRefreshing(false);
      }
    },
    [staticDemo, urlDemo, applyOverviewSnapshot, buildDemoOverviewWithOverrides],
  );

  useEffect(() => {
    let es: EventSource | null = null;
    let hideTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;
    let mounted = true;
    let serverReady = false;

    if (staticDemo) setStreamState('static');

    const clearReconnect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeStream = () => {
      clearReconnect();
      if (es) {
        es.close();
        es = null;
      }
    };

    const connectStream = () => {
      if (!mounted || staticDemo || !serverReady || es || authRequiredRef.current) return;
      const source = new EventSource(`/api/stream${demoSuffix}`);
      es = source;
      source.onopen = () => {
        reconnectAttempts = 0;
        setStreamState('live');
      };
      source.onmessage = (ev) => {
        try {
          const payload = JSON.parse(ev.data) as OverviewPayload;
          applyOverviewSnapshot(payload);
        } catch {
          // ignore keepalive
        }
      };
      source.onerror = () => {
        if (es !== source) return;
        setStreamState('reconnecting');
        // CONNECTING means the browser is already retrying; CLOSED means it gave up
        // (non-200 response such as 401/502), so retry ourselves with backoff.
        if (source.readyState !== EventSource.CLOSED) return;
        source.close();
        es = null;
        if (!mounted || document.visibilityState === 'hidden') return;
        const delay = Math.min(30000, 2000 * 2 ** reconnectAttempts);
        reconnectAttempts += 1;
        clearReconnect();
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          // A plain fetch surfaces 401 (session expired) as the login screen.
          void fetchOverview().then(() => connectStream());
        }, delay);
      };
    };

    void fetchConfig().then((ok) => {
      if (!mounted || !ok || staticDemo) return;
      serverReady = true;
      void fetchOverview();
      if (document.visibilityState !== 'hidden') {
        connectStream();
      }
    });

    const onVisibilityChange = () => {
      if (!serverReady || staticDemo) return;
      if (document.visibilityState === 'hidden') {
        if (hideTimer !== null) window.clearTimeout(hideTimer);
        // Disconnect SSE shortly after hiding the tab so server stops SSH/Docker polling while idle
        hideTimer = window.setTimeout(() => {
          closeStream();
          setStreamState('paused');
        }, 5000);
      } else {
        if (hideTimer !== null) {
          window.clearTimeout(hideTimer);
          hideTimer = null;
        }
        if (!es) {
          reconnectAttempts = 0;
          clearReconnect();
          setStreamState('connecting');
          void fetchOverview();
          connectStream();
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      closeStream();
    };
  }, [fetchConfig, fetchOverview, applyOverviewSnapshot, demoSuffix, staticDemo]);

  useEffect(() => {
    if (!staticDemo) return;
    const t = setInterval(() => {
      applyOverviewSnapshot(buildDemoOverviewWithOverrides());
    }, appearance.refreshIntervalSec * 1000);
    return () => clearInterval(t);
  }, [staticDemo, appearance.refreshIntervalSec, applyOverviewSnapshot, buildDemoOverviewWithOverrides]);

  useEffect(() => {
    if (staticDemo || authRequired) return;
    void fetch('/api/poll-interval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intervalMs: appearance.refreshIntervalSec * 1000,
      }),
    }).catch(() => {});
  }, [appearance.refreshIntervalSec, staticDemo, authRequired]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setLoginError(body.error || 'Authentication failed');
        return;
      }
      setPasswordInput('');
      setAuthRequired(null);
      await fetchConfig();
      await fetchOverview(true);
    } catch {
      setLoginError('Network error while authenticating');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setConfig(null);
    setOverview(null);
    setAuthRequired({ mode: 'password' });
  };

  const toggleDemoMode = async () => {
    if (!config || staticDemo) return;
    const nextDemo = !config.demoMode;
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demoMode: nextDemo }),
    });
    await fetchConfig();
    await fetchOverview(true);
  };

  const checkUpdatesNow = async () => {
    if (staticDemo) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      applyOverviewSnapshot(buildDemoOverviewWithOverrides());
      return;
    }
    const res = await fetch('/api/updates/check', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as OverviewPayload;
      applyOverviewSnapshot(data);
    }
  };

  const controlStack = async (serverId: string, stack: string, action: 'stop' | 'start') => {
    if (staticDemo) {
      const nextState = action === 'stop' ? 'exited' : 'running';
      const nextStatus = action === 'stop' ? 'Exited (0) just now' : 'Up just now';
      const baseContainers = overview?.containers ?? buildStaticDemoOverview(STATIC_DEMO_CONFIG).containers;
      const nextOverrides: DemoContainerOverrideMap = { ...demoContainerStatesRef.current };
      for (const c of baseContainers) {
        if (c.serverId === serverId && c.project === stack) {
          nextOverrides[demoContainerKey(c.serverId, c.name)] = {
            state: nextState,
            status: nextStatus,
          };
        }
      }
      demoContainerStatesRef.current = nextOverrides;
      saveDemoContainerOverrides(nextOverrides);
      applyOverviewSnapshot(buildDemoOverviewWithOverrides());
      return;
    }

    const postWithPin = async (url: string, payload: unknown, reason: string) => {
      const doReq = (pinOverride?: string) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildPinHeaders(pinOverride) },
          body: JSON.stringify(payload),
        });
      let res = await doReq();
      if (res.status === 401) {
        const body = (await res.clone().json().catch(() => ({}))) as { error?: string };
        if (body.error?.toLowerCase().includes('pin')) {
          clearStoredPin();
          const nextPin = await requestPin(reason);
          if (!nextPin) return res;
          res = await doReq(nextPin);
        }
      }
      return res;
    };

    const res = await postWithPin(
      `/api/stacks/control${demoSuffix}`,
      { serverId, stack, action },
      `Enter PIN to ${action} stack ${stack}.`,
    );
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      overview?: OverviewPayload;
    };
    if (!res.ok) {
      throw new Error(body.error || `Request failed (${res.status})`);
    }
    if (body.overview) {
      applyOverviewSnapshot(body.overview);
    } else {
      await fetchOverview(true);
    }
  };

  const controlContainers = async (
    targets: Array<{ serverId: string; containerName: string }>,
    action: 'stop' | 'start' | 'restart',
  ) => {
    if (targets.length === 0) return;
    if (staticDemo) {
      const nextState = action === 'stop' ? 'exited' : 'running';
      const nextStatus =
        action === 'stop'
          ? 'Exited (0) just now'
          : action === 'restart'
            ? 'Up 1 second'
            : 'Up just now';
      const nextOverrides: DemoContainerOverrideMap = { ...demoContainerStatesRef.current };
      for (const t of targets) {
        nextOverrides[demoContainerKey(t.serverId, t.containerName)] = {
          state: nextState,
          status: nextStatus,
        };
      }
      demoContainerStatesRef.current = nextOverrides;
      saveDemoContainerOverrides(nextOverrides);
      applyOverviewSnapshot(buildDemoOverviewWithOverrides());
      return;
    }

    const doContainerReq = (pinOverride?: string) =>
      fetch(`/api/containers/control${demoSuffix}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildPinHeaders(pinOverride) },
        body: JSON.stringify({ targets, action }),
      });
    let res = await doContainerReq();
    if (res.status === 401) {
      const errBody = (await res.clone().json().catch(() => ({}))) as { error?: string };
      if (errBody.error?.toLowerCase().includes('pin')) {
        clearStoredPin();
        const nextPin = await requestPin(`Enter PIN to ${action} ${targets.length === 1 ? targets[0].containerName : `${targets.length} containers`}.`);
        if (nextPin) res = await doContainerReq(nextPin);
      }
    }
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      results?: Array<{ serverId: string; ok: boolean; error?: string }>;
      overview?: OverviewPayload;
    };
    if (body.overview) {
      applyOverviewSnapshot(body.overview);
    } else if (res.ok) {
      await fetchOverview(true);
    }
    const failures = (body.results || []).filter((r) => !r.ok);
    if (!res.ok || failures.length > 0) {
      throw new Error(
        body.error ||
          failures.map((f) => `${f.serverId}: ${f.error || 'failed'}`).join(' · ') ||
          `Request failed (${res.status})`,
      );
    }
  };

  const handleSaveSecrets = useCallback(
    async (updates: Record<string, string>): Promise<SaveSecretsResult> => {
      if (!config) {
        return { ok: false, error: 'Configuration is still loading.' };
      }
      if (config.readOnly) {
        return { ok: false, error: 'Mutations disabled while READ_ONLY=true.' };
      }
      if (staticDemo) {
        const envKeys = new Set(config.envSecretKeys || []);
        const nextKeys = new Set(config.configuredSecretKeys || []);
        for (const [key, rawVal] of Object.entries(updates)) {
          if (envKeys.has(key)) continue;
          if (rawVal.trim()) nextKeys.add(key);
          else nextKeys.delete(key);
        }
        const configuredSecretKeys = Array.from(nextKeys);
        setConfig((prev) =>
          prev
            ? {
                ...prev,
                configuredSecretKeys,
              }
            : prev,
        );
        return {
          ok: true,
          demoMode: true,
          configuredSecretKeys,
          envSecretKeys: config.envSecretKeys || [],
        };
      }

      try {
        const res = await fetch(`/api/secrets${demoSuffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        });
        if (res.status === 401) {
          const body = (await res.json().catch(() => ({}))) as {
            authMode?: 'proxy' | 'password';
            error?: string;
          };
          setAuthRequired({
            mode: body.authMode || 'password',
            reason: body.error,
          });
          return { ok: false, error: body.error || 'Authentication required' };
        }
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          demoMode?: boolean;
          configuredSecretKeys?: string[];
          envSecretKeys?: string[];
          error?: string;
        };
        if (!res.ok) {
          return {
            ok: false,
            error: body.error || `Failed to save secrets (HTTP ${res.status})`,
          };
        }
        const cfgOk = await fetchConfig();
        if (cfgOk) {
          await fetchOverview(true);
        }
        return {
          ok: true,
          demoMode: Boolean(body.demoMode),
          configuredSecretKeys: body.configuredSecretKeys,
          envSecretKeys: body.envSecretKeys,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [config, staticDemo, demoSuffix, fetchConfig, fetchOverview],
  );

  if (authRequired) {
    return (
      <LoginScreen
        mode={authRequired.mode}
        reason={authRequired.reason}
        theme={appearance.theme}
        password={passwordInput}
        error={loginError}
        submitting={loggingIn}
        onPasswordChange={setPasswordInput}
        onSubmit={handleLogin}
      />
    );
  }

  if (!config) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 ink-1">
        <CozyBackdrop theme={appearance.theme} />
        <div className="liquid-glass rounded-3xl px-6 py-5 text-sm">
          {loadError ? `Failed to load dashboard: ${loadError}` : 'Loading dashboard...'}
        </div>
      </div>
    );
  }

  return (
    <PrivacyProvider config={config}>
      <WorkspaceShell
        config={config}
        overview={overview}
        cpuHistory={cpuHistory}
        latencyHistory={latencyHistory}
        loadError={loadError}
        staticDemo={staticDemo}
        refreshing={refreshing}
        lastUpdatedAt={lastUpdatedAt}
        streamState={streamState}
        appearance={appearance}
        setAppearance={setAppearance}
        onRefresh={() => fetchOverview(true)}
        onToggleDemoMode={toggleDemoMode}
        onCheckUpdates={checkUpdatesNow}
        onControlStack={controlStack}
        onControlContainers={controlContainers}
        onSaveSecrets={handleSaveSecrets}
        onLogout={handleLogout}
        onRequestPin={requestPin}
      />
      {pinModal}
      <ClipboardToastHost />
    </PrivacyProvider>
  );
};
