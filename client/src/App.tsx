import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Command,
  Menu,
  PanelRight,
  RefreshCw,
  Server,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  OverviewPayload,
  SanitizedHomelabConfig,
  SanitizedServerConfig,
} from '../../shared/types';
import { AppsAndInsights } from './components/AppsAndInsights';
import { CommandPalette } from './components/CommandPalette';
import { CozyBackdrop, normalizeBackdropTheme } from './components/CozyBackdrop';
import { FileExplorer } from './components/FileExplorer';
import { FlowTopology } from './components/FlowTopology';
import { GoblinDiagramModal } from './components/GoblinDiagramModal';
import { LeftNavRail } from './components/LeftNavRail';
import { OverviewClusterStrip, OverviewInsights } from './components/OverviewInsights';
import { RightLiveRail } from './components/RightLiveRail';
import { ServerCard } from './components/ServerCard';
import { ServersAndDisks } from './components/ServersAndDisks';
import { SlidersPopover, type AppearanceSettings } from './components/SlidersPopover';
import { WorkspaceDrawer, type DrawerTab } from './components/WorkspaceDrawer';

export type NavPage = 'overview' | 'apps' | 'flows' | 'servers' | 'files' | 'terminals';

const VALID_PAGES = new Set<NavPage>(['overview', 'apps', 'flows', 'servers', 'files', 'terminals']);

function parsePageFromHash(): NavPage {
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as NavPage;
  return VALID_PAGES.has(raw) ? raw : 'overview';
}

const APPEARANCE_STORAGE_KEY = 'sethihomelab_appearance_v6';

const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'graphite',
  backdropDim: 0,
  flowSpeedSec: 2.0,
  refreshIntervalSec: 8,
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

const PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Cluster Overview',
  apps: 'Apps & Services',
  flows: 'Topology & Data Flows',
  servers: 'Servers, Disks & Containers',
  files: 'Filesystem Explorer',
  terminals: 'Interactive Terminals & Logs',
};

const LEFT_COLLAPSED_KEY = 'sethihomelab_left_collapsed';
const RIGHT_OPEN_KEY = 'sethihomelab_right_open';

export const App: React.FC = () => {
  const [config, setConfig] = useState<SanitizedHomelabConfig | null>(null);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [cpuHistory, setCpuHistory] = useState<Record<string, number[]>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState<NavPage>(parsePageFromHash);
  const [appsHostFilter, setAppsHostFilter] = useState<string | null>(null);
  const [serversHostFilter, setServersHostFilter] = useState<string | null>(null);
  const [serversSectionTab, setServersSectionTab] = useState<'nodes' | 'containers'>('nodes');
  const [filesTarget, setFilesTarget] = useState<{ serverId: string; path?: string; nonce: number }>({
    serverId: '',
    nonce: 0,
  });
  const [activeFlowId, setActiveFlowId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [slidersOpen, setSlidersOpen] = useState(false);
  const [goblinOpen, setGoblinOpen] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(() => {
    try {
      return localStorage.getItem(LEFT_COLLAPSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [rightOpen, setRightOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(RIGHT_OPEN_KEY);
      if (saved !== null) return saved === 'true';
      return typeof window !== 'undefined' ? window.innerWidth >= 1200 : true;
    } catch {
      return true;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastTickAgeSec, setLastTickAgeSec] = useState(0);
  const brandClicksRef = useRef<{ count: number; timer?: number }>({ count: 0 });

  const hasSavedAppearanceRef = useRef<boolean>((() => {
    try {
      return Boolean(localStorage.getItem(APPEARANCE_STORAGE_KEY));
    } catch {
      return false;
    }
  })());
  const [appearance, setAppearance] = useState<AppearanceSettings>(loadSavedAppearance);

  const [tabs, setTabs] = useState<DrawerTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const navigate = useCallback((nextPage: NavPage) => {
    setPage(nextPage);
    const targetHash = `#${nextPage}`;
    if (window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => setPage(parsePageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', normalizeBackdropTheme(appearance.theme));
    root.style.setProperty('--bg-dim', String(appearance.backdropDim));
    root.style.setProperty('--flow-speed', `${appearance.flowSpeedSec}s`);
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
  }, [appearance]);

  useEffect(() => {
    try {
      localStorage.setItem(LEFT_COLLAPSED_KEY, String(leftCollapsed));
    } catch {
      // ignore
    }
  }, [leftCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_OPEN_KEY, String(rightOpen));
    } catch {
      // ignore
    }
  }, [rightOpen]);

  const applyOverviewSnapshot = useCallback((data: OverviewPayload) => {
    setOverview(data);
    setLoadError(null);
    setLastTickAgeSec(0);
    setCpuHistory((prev) => {
      const next: Record<string, number[]> = { ...prev };
      for (const [id, host] of Object.entries(data.hosts)) {
        const list = next[id] ? [...next[id], host.cpuPercent] : [host.cpuPercent];
        next[id] = list.slice(-24);
      }
      return next;
    });
  }, []);

  const fetchConfig = useCallback(async () => {
    const res = await fetch('/api/config');
    if (!res.ok) throw new Error(`Failed to load config (${res.status})`);
    const cfg = (await res.json()) as SanitizedHomelabConfig;
    setConfig(cfg);
    document.title = cfg.brand.subtitle ? `${cfg.brand.name} — ${cfg.brand.subtitle}` : cfg.brand.name;
    setActiveFlowId((cur) => cur || cfg.flows[0]?.id || '');
    setFilesTarget((cur) => (cur.serverId ? cur : { ...cur, serverId: cfg.servers[0]?.id || '' }));
    if (!hasSavedAppearanceRef.current) {
      hasSavedAppearanceRef.current = true;
      setAppearance((cur) => ({
        ...cur,
        theme: normalizeBackdropTheme(cfg.brand.defaultBackdrop),
        showMascots: cfg.brand.showMascots,
      }));
    }
  }, []);

  const fetchOverview = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      try {
        const res = await fetch(`/api/overview${force ? '?refresh=1' : ''}`);
        if (!res.ok) throw new Error(`Overview error (${res.status})`);
        const data = (await res.json()) as OverviewPayload;
        applyOverviewSnapshot(data);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (force) setRefreshing(false);
      }
    },
    [applyOverviewSnapshot],
  );

  useEffect(() => {
    void fetchConfig()
      .then(() => fetchOverview())
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)));

    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data) as OverviewPayload;
        applyOverviewSnapshot(payload);
      } catch {
        // ignore keepalive
      }
    };

    const ageTimer = setInterval(() => setLastTickAgeSec((s) => s + 1), 1000);
    return () => {
      es.close();
      clearInterval(ageTimer);
    };
  }, [fetchConfig, fetchOverview, applyOverviewSnapshot]);

  useEffect(() => {
    void fetch('/api/poll-interval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalMs: appearance.refreshIntervalSec * 1000 }),
    }).catch(() => {});
  }, [appearance.refreshIntervalSec]);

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
    [navigate],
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

  const handleBrandIconClick = () => {
    const state = brandClicksRef.current;
    state.count += 1;
    if (state.timer) window.clearTimeout(state.timer);
    if (state.count >= 3) {
      state.count = 0;
      setGoblinOpen(true);
      return;
    }
    state.timer = window.setTimeout(() => {
      state.count = 0;
    }, 650);
  };

  const toggleDemoMode = async () => {
    if (!config) return;
    const nextDemo = !config.demoMode;
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demoMode: nextDemo }),
    });
    await fetchConfig();
    await fetchOverview(true);
  };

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

  const hosts = overview?.hosts || {};
  const containers = overview?.containers || [];
  const appHealth = overview?.appHealth || {};
  const appInsights = overview?.appInsights || {};
  const onlineHostsCount = config.servers.filter((s) => hosts[s.id]?.online).length;
  const runningContainersCount = containers.filter((c) => c.state === 'running').length;
  const upgradesCount = containers.filter((c) => c.imageUpdate?.status === 'update-available').length;

  const serverGridCols =
    config.servers.length === 1
      ? 'grid-cols-1 max-w-xl'
      : config.servers.length === 2 || config.servers.length === 4
        ? 'grid-cols-1 @lg:grid-cols-2'
        : 'grid-cols-1 @lg:grid-cols-2 @[820px]:grid-cols-3';

  const checkUpdatesNow = async () => {
    const res = await fetch('/api/updates/check', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as OverviewPayload;
      applyOverviewSnapshot(data);
    }
  };

  const bottomPaddingClass =
    page === 'terminals' || tabs.length === 0
      ? 'pb-6'
      : drawerOpen
        ? 'pb-[300px] lg:pb-4'
        : 'pb-16 lg:pb-4';

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden ink-1 flex flex-col lg:flex-row">
      <CozyBackdrop theme={appearance.theme} />

      {/* Left Navigation Dock */}
      <LeftNavRail
        brand={config.brand}
        demoMode={config.demoMode}
        appsCount={config.apps.length}
        upgradesCount={upgradesCount}
        tabsCount={tabs.length}
        activePage={page}
        collapsed={leftCollapsed}
        mobileOpen={mobileNavOpen}
        lastTickAgeSec={lastTickAgeSec}
        onCloseMobile={() => setMobileNavOpen(false)}
        onToggleCollapse={() => setLeftCollapsed((c) => !c)}
        onNavigate={navigate}
        onToggleDemoMode={() => void toggleDemoMode()}
        onBrandClick={handleBrandIconClick}
        onOpenSearch={() => setPaletteOpen(true)}
        onOpenSettings={() => setSlidersOpen((s) => !s)}
        onOpenGoblin={() => setGoblinOpen(true)}
      />

      {/* Center Fluid Workspace */}
      <div className="flex-1 min-w-0 flex flex-col lg:h-full lg:overflow-hidden">
        {/* Slim Contextual Topbar */}
        <header className="shrink-0 h-14 px-3 sm:px-6 border-b border-white/[0.07] bg-[#0b0b0e]/85 backdrop-blur-md flex items-center justify-between gap-3 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden surface-chip rounded-xl p-1.5 ink-2 hover:ink-1 cursor-pointer"
              aria-label="Open navigation drawer"
            >
              <Menu className="w-4 h-4" />
            </button>

            <h1 className="truncate text-sm sm:text-base font-semibold tracking-tight ink-1">
              {PAGE_TITLES[page]}
            </h1>

            <div className="hidden md:flex items-center gap-2.5 pl-2.5 border-l border-white/10 text-[11px] font-mono ink-3">
              <span className="inline-flex items-center gap-1" title="Online servers">
                <Server className="w-3 h-3" />
                {onlineHostsCount}/{config.servers.length}
              </span>
              <span className="inline-flex items-center gap-1" title="Running containers">
                <Box className="w-3 h-3" />
                {runningContainersCount}/{containers.length}
              </span>
              {upgradesCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setServersSectionTab('containers');
                    navigate('servers');
                  }}
                  title="Container updates available — click to inspect"
                  className="pill-warn rounded-full border px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                >
                  {upgradesCount} updates
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs cursor-pointer"
              title="Quick Jump (Cmd+K or /)"
            >
              <Command className="w-3.5 h-3.5 ink-2" />
              <span className="hidden sm:inline font-medium">Search</span>
              <kbd className="surface-chip hidden sm:inline rounded px-1.5 py-0.5 text-[10px] font-sans ink-2">
                ⌘ K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setSlidersOpen((s) => !s)}
              className="liquid-pill rounded-full p-2 cursor-pointer"
              title="Appearance, Theme & Refresh Settings"
              aria-label="Appearance and Telemetry Settings"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void fetchOverview(true)}
              className="liquid-pill rounded-full p-2 cursor-pointer"
              title="Refresh metrics now"
              aria-label="Refresh metrics"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                  setMobileInspectorOpen((o) => !o);
                } else {
                  setRightOpen((o) => !o);
                }
              }}
              title={rightOpen ? 'Collapse right inspector' : 'Open right inspector'}
              aria-label="Toggle live inspector panel"
              className={`rounded-full p-2 cursor-pointer transition ${
                rightOpen || mobileInspectorOpen
                  ? 'liquid-pill ink-1'
                  : 'surface-chip ink-2 hover:ink-1'
              }`}
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className={`flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4 space-y-4 ${bottomPaddingClass}`}>
          {loadError && (
            <div className="pill-err rounded-2xl border px-4 py-2.5 text-xs">
              {loadError}
            </div>
          )}

          <div key={page} className="animate-panel-in space-y-4">
            {/* PAGE: OVERVIEW (Bento Telemetry + Node Grid + Key Services) */}
            {page === 'overview' && (
              <>
                <OverviewClusterStrip
                  servers={config.servers}
                  hosts={hosts}
                  containers={containers}
                  apps={config.apps}
                  appHealth={appHealth}
                  onNavigateServers={() => {
                    setServersSectionTab('nodes');
                    navigate('servers');
                  }}
                  onNavigateApps={() => navigate('apps')}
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
                        onOpenTerminal={openTerminal}
                        onBrowseFiles={(srv) => openFiles(srv.id)}
                        onInspectDisks={(id) => {
                          setServersHostFilter(id);
                          setServersSectionTab('nodes');
                          navigate('servers');
                        }}
                      />
                    ))}
                  </div>
                </section>

                <OverviewInsights
                  apps={config.apps}
                  servers={config.servers}
                  appHealth={appHealth}
                  appInsights={appInsights}
                  onNavigateApps={() => navigate('apps')}
                />
              </>
            )}

            {/* PAGE: APPS & INSIGHTS */}
            {page === 'apps' && (
              <AppsAndInsights
                apps={config.apps}
                servers={config.servers}
                containers={containers}
                appHealth={appHealth}
                appInsights={appInsights}
                selectedHostFilter={appsHostFilter}
                searchQuery={searchQuery}
                compact={appearance.compactCards}
                onSelectHostFilter={setAppsHostFilter}
                onSearchChange={setSearchQuery}
                onOpenLogs={openLogs}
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
                dozzleUrl={config.integrations.dozzleUrl}
                onOpenLogs={openLogs}
                onOpenTerminal={openTerminal}
                onOpenGoblinEasterEgg={() => setGoblinOpen(true)}
              />
            )}

            {/* PAGE: SERVERS & DISKS */}
            {page === 'servers' && (
              <ServersAndDisks
                servers={config.servers}
                hosts={hosts}
                containers={containers}
                selectedHostFilter={serversHostFilter}
                activeTab={serversSectionTab}
                onChangeTab={setServersSectionTab}
                dozzleUrl={config.integrations.dozzleUrl}
                wudUrl={config.integrations.wudUrl}
                onSelectHostFilter={setServersHostFilter}
                onOpenLogs={openLogs}
                onOpenTerminal={openTerminal}
                onBrowseFiles={(serverId, path) => openFiles(serverId, path)}
                onCheckUpdates={checkUpdatesNow}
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
                onSelectServer={(serverId) =>
                  setFilesTarget((prev) => ({ serverId, path: '~', nonce: prev.nonce + 1 }))
                }
              />
            )}

            {/* PAGE: TERMINALS */}
            {page === 'terminals' && (
              <WorkspaceDrawer
                tabs={tabs}
                activeTabId={activeTabId}
                open={true}
                fullPage={true}
                servers={config.servers}
                pinRequired={config.terminalPinRequired}
                dozzleUrl={config.integrations.dozzleUrl}
                onSelectTab={setActiveTabId}
                onCloseTab={closeTab}
                onToggleOpen={() => {}}
                onOpenTerminal={openTerminal}
              />
            )}
          </div>
        </main>

        {/* Compact Slide-up Log / Tab Drawer Docked to Center Column on Desktop */}
        {page !== 'terminals' && (
          <WorkspaceDrawer
            tabs={tabs}
            activeTabId={activeTabId}
            open={drawerOpen}
            embeddedDocked={true}
            servers={config.servers}
            pinRequired={config.terminalPinRequired}
            dozzleUrl={config.integrations.dozzleUrl}
            onSelectTab={setActiveTabId}
            onCloseTab={closeTab}
            onToggleOpen={() => setDrawerOpen((o) => !o)}
            onOpenTerminal={openTerminal}
          />
        )}
      </div>

      {/* Right Live Inspector & Consoles Panel */}
      <RightLiveRail
        open={rightOpen}
        mobileOpen={mobileInspectorOpen}
        servers={config.servers}
        hosts={hosts}
        apps={config.apps}
        appHealth={appHealth}
        containers={containers}
        integrations={config.integrations}
        tailscaleLivePeers={overview?.tailscalePeers || []}
        tailscaleConfigPeers={config.tailscale?.peers}
        onCloseMobile={() => setMobileInspectorOpen(false)}
        onToggleOpen={() => setRightOpen(false)}
        onOpenLogs={openLogs}
        onInspectUpdates={() => {
          setServersSectionTab('containers');
          navigate('servers');
        }}
        onNavigateNodes={(serverId) => {
          setServersHostFilter(serverId ?? null);
          setServersSectionTab('nodes');
          navigate('servers');
        }}
        onNavigateApps={() => navigate('apps')}
      />

      {/* Appearance & Telemetry Popover */}
      <SlidersPopover
        open={slidersOpen}
        settings={appearance}
        onChange={setAppearance}
        onReset={() => setAppearance(DEFAULT_APPEARANCE)}
        onClose={() => setSlidersOpen(false)}
      />

      {/* Command Palette */}
      <CommandPalette
        open={paletteOpen}
        servers={config.servers}
        apps={config.apps}
        containers={containers}
        flows={config.flows}
        integrations={config.integrations}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onOpenFlow={openFlow}
        onOpenFiles={(srv) => openFiles(srv.id)}
        onOpenTerminal={openTerminal}
        onOpenLogs={openLogs}
        onOpenGoblinEasterEgg={() => setGoblinOpen(true)}
      />

      {/* Easter Egg: Goblinmine/homelab-diagram Full Interactive Blueprint */}
      <GoblinDiagramModal
        open={goblinOpen}
        onClose={() => setGoblinOpen(false)}
        config={config}
        hosts={hosts}
        containers={containers}
        appHealth={appHealth}
      />
    </div>
  );
};
