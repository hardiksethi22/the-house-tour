import type { SanitizedSecurityAuditConfig, SecurityAuditConfig } from './audit.js';
import type { SanitizedTailscaleConfig, TailscaleConfig } from './tailmesh.js';

export * from './audit.js';
export * from './tailmesh.js';

export type MascotKind = 'cloud-chan' | 'home-kun' | 'pocket-bot';
export type AccentTone = 'sky' | 'peach' | 'mint' | 'lavender' | 'rose' | 'amber';
export type AppCategory = 'media' | 'photos' | 'observability' | 'productivity' | 'network';
export type BackdropTheme =
  | 'graphite'
  | 'obsidian'
  | 'warm-charcoal'
  | 'white'
  | 'midnight-glass'
  | 'sakura-night'
  | 'obsidian-slate';

export interface BrandConfig {
  name: string;
  subtitle: string;
  defaultBackdrop: BackdropTheme;
  showMascots: boolean;
}

export interface ServerDockerConfig {
  mode: 'socket' | 'tcp' | 'ssh' | 'none';
  socketPath?: string;
  host?: string;
  port?: number;
}

export interface ServerSshConfig {
  host: string;
  port?: number;
  username: string;
  privateKeyPath?: string;
  sshAlias?: string;
  jumpHost?: string;
  enabled?: boolean;
}

export type ServerPlatform = 'linux' | 'android' | 'edge-android';

export interface ServerConfig {
  id: string;
  name: string;
  hostname: string;
  role: string;
  mascot: MascotKind;
  accent: AccentTone;
  platform?: ServerPlatform;
  os: string;
  arch: string;
  tailscaleIp: string;
  lanIp?: string;
  specs: {
    cores: number;
    cpuModel: string;
    memoryGb: number;
    diskGb?: number;
  };
  docker: ServerDockerConfig;
  ssh?: ServerSshConfig;
  metricsMode: 'ssh-linux' | 'ssh-termux' | 'local-linux';
  mounts?: string[];
  externalLinks?: {
    dozzleUrl?: string;
    beszelUrl?: string;
    portainerUrl?: string;
    consoleUrl?: string;
    consoleLabel?: string;
    consoleIcon?: string;
    casaosUrl?: string;
  };
}

export type HealthCheckStrategy = 'auto' | 'http' | 'docker' | 'ssh-http';

export type HealthProbeSource = 'http' | 'docker-fallback' | 'docker' | 'ssh-http';

export interface AppConfig {
  id: string;
  name: string;
  description: string;
  category: AppCategory;
  serverId: string;
  containerName?: string;
  url: string;
  altUrl?: string;
  healthUrl?: string;
  healthCheckStrategy?: HealthCheckStrategy;
  icon: string;
  accent: AccentTone;
  dozzleUrl?: string;
  featured?: boolean;
  autoDiscovered?: boolean;
  insightConfig?: {
    type:
      | 'immich'
      | 'uptime-kuma'
      | 'jellyfin'
      | 'qbittorrent'
      | 'radarr'
      | 'sonarr'
      | 'prowlarr'
      | 'seerr'
      | 'wud'
      | 'beszel'
      | 'nextcloud'
      | 'vaultwarden'
      | 'n8n'
      | 'syncthing'
      | 'adguard'
      | 'dozzle'
      | 'frigate'
      | 'watchyourlan';
    apiKeyEnv?: string;
    apiKey?: string;
    username?: string;
    passwordEnv?: string;
    statusSlug?: string;
  };
}

export interface AppInsightMetric {
  label: string;
  value: string;
}

export interface AppInsight {
  appId: string;
  status: 'ok' | 'degraded' | 'auth-needed' | 'offline';
  summary: string;
  metrics: AppInsightMetric[];
  updatedAt: string;
}

export interface DiskMountHealth {
  filesystem: string;
  mountpoint: string;
  fsType?: string;
  usedGb: number;
  totalGb: number;
  usedPercent: number;
  smartStatus?: 'PASSED' | 'FAILED' | 'UNKNOWN';
  smartTempC?: number;
  smartPowerOnHours?: number;
  smartReallocatedSectors?: number;
  smartPendingSectors?: number;
  health: 'healthy' | 'warning' | 'critical';
  isNetworkMount?: boolean;
}

export interface FlowNodeConfig {
  id: string;
  label: string;
  sublabel?: string;
  kind: 'app' | 'server' | 'external' | 'storage';
  serverId?: string;
  appId?: string;
  containerName?: string;
  boundContainerId?: string;
  url?: string;
  icon: string;
  accent?: AccentTone;
  x: number;
  y: number;
}

export type HandleSide =
  | 'left'
  | 'left-top'
  | 'left-bottom'
  | 'right'
  | 'right-top'
  | 'right-bottom'
  | 'top'
  | 'bottom';

export interface FlowEdgeConfig {
  id: string;
  source: string;
  target: string;
  sourceHandle?: HandleSide;
  targetHandle?: HandleSide;
  label?: string;
  labelOffsetX?: number;
  labelOffsetY?: number;
  stepPosition?: number;
  stepOffset?: number;
  animated?: boolean;
  accent?: AccentTone;
}

export interface FlowGroupConfig {
  id: string;
  label: string;
  description: string;
  nodes: FlowNodeConfig[];
  edges: FlowEdgeConfig[];
}

export interface IntegrationsConfig {
  dozzleUrl?: string;
  beszelUrl?: string;
  uptimeKumaUrl?: string;
  portainerUrl?: string;
  wudUrl?: string;
  ntfyUrl?: string;
  adguardUrl?: string;
  syncthingUrl?: string;
}

export interface HomelabConfig {
  demoMode?: boolean;
  pollIntervalMs?: number;
  hostFsPrefix?: string;
  brand: BrandConfig;
  integrations: IntegrationsConfig;
  servers: ServerConfig[];
  apps: AppConfig[];
  flows: FlowGroupConfig[];
  tailscale?: TailscaleConfig;
  securityAudit?: SecurityAuditConfig;
}

export interface SanitizedServerConfig extends Omit<ServerConfig, 'ssh' | 'docker'> {
  sshEnabled: boolean;
  sshUsername?: string;
  sshTarget?: string;
  sshJumpHost?: string;
  dockerEnabled: boolean;
  dockerMode: ServerDockerConfig['mode'];
}

export interface SanitizedHomelabConfig {
  demoMode: boolean;
  readOnly: boolean;
  authMode: 'none' | 'proxy' | 'password';
  trustedUser?: string;
  terminalPinRequired: boolean;
  configuredSecretKeys: string[];
  envSecretKeys?: string[];
  hostFsPrefix?: string;
  brand: BrandConfig;
  integrations: IntegrationsConfig;
  servers: SanitizedServerConfig[];
  apps: AppConfig[];
  flows: FlowGroupConfig[];
  tailscale?: SanitizedTailscaleConfig;
  securityAudit?: SanitizedSecurityAuditConfig;
}

export interface TailscaleLivePeer {
  hostName: string;
  dnsName: string;
  tailscaleIp: string;
  tailscaleIps?: string[];
  os: string;
  online: boolean;
  active?: boolean;
  isSelf?: boolean;
  curAddr?: string;
  relay?: string;
  rxBytes?: number;
  txBytes?: number;
  lastSeen?: string;
  tags?: string[];
  userLogin?: string;
  expiryDisabled?: boolean;
  keyExpiry?: string;
  advertisedRoutes?: string[];
  approvedRoutes?: string[];
  exitNode?: boolean;
  exitNodeOption?: boolean;
}

export interface ContainerImageUpdate {
  status: 'up-to-date' | 'update-available' | 'unknown';
  currentTag: string;
  latestTag?: string;
  localDigest?: string;
  remoteDigest?: string;
  source: 'wud' | 'registry' | 'demo';
  checkedAt: string;
}

export interface ContainerInfo {
  id: string;
  name: string;
  serverId: string;
  image: string;
  imageDigest?: string;
  imageUpdate?: ContainerImageUpdate;
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'dead' | 'unknown';
  status: string;
  health: 'healthy' | 'unhealthy' | 'starting' | 'none';
  project?: string;
  restartPolicy?: string;
  networkMode?: string;
  ports: string[];
  portBindings?: Array<{ ip?: string; publicPort?: number; privatePort: number; type: string }>;
  privileged?: boolean;
  networks: string[];
  mounts: string[];
  cpuPercent: number | null;
  memoryUsedMb: number | null;
  memoryLimitMb: number | null;
}

export interface HostServiceCheck {
  id: string;
  name: string;
  status: 'healthy' | 'degraded' | 'offline' | 'unknown';
  summary: string;
  detail?: string;
  latencyMs?: number;
  checkedAt?: string;
}

export interface HostAutoUpdateEntry {
  name: string;
  image: string;
  kind?: string;
  fromDigest?: string;
  toDigest?: string;
}

export interface HostAutoUpdateRunSummary {
  runAt: string;
  status: 'ok' | 'partial' | 'error';
  updatedCount: number;
  errorCount: number;
  durationSec?: number;
  updatedNames: string[];
}

export interface HostAutoUpdateStatus {
  host?: string;
  schedule: string;
  scheduler?: 'systemd' | 'cron' | 'unknown';
  timerActive?: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
  durationSec?: number;
  status: 'ok' | 'partial' | 'error' | 'scheduled' | 'unknown';
  checkedCount: number;
  updatedCount: number;
  upToDateCount: number;
  skippedPinnedCount: number;
  skippedStoppedCount?: number;
  errorCount: number;
  updated: HostAutoUpdateEntry[];
  upToDate?: string[];
  pinned: HostAutoUpdateEntry[];
  skippedStopped?: string[];
  errors: Array<{ name: string; error: string }>;
  prunedSpace?: string;
  recentRuns?: HostAutoUpdateRunSummary[];
}

export interface EdgeStorageStats {
  stagedFilesCount?: number;
  stagedSizeMb?: number;
  oldestFile?: string;
  oldestAgeDays?: number;
  daysUntilCleanup?: number;
  nextCleanupIn?: string;
  cleanupStatus?: string;
  healthUrlReachable?: boolean;
}

export type JobKind = 'systemd-timer' | 'cron';
export type JobStatus = 'active' | 'running' | 'failed' | 'disabled' | 'idle' | 'unknown';

export interface ManagedJob {
  id: string;
  serverId: string;
  serverName: string;
  name: string;
  kind: JobKind;
  scope: 'user' | 'system';
  /** Raw cron expression, systemd timer/calendar spec, or unit reference. */
  schedule: string;
  /** Target command (for cron) or activated service unit (for systemd-timer). */
  command: string;
  /** Stable identifier used by API actions: service/timer unit name or cron slug. */
  target: string;
  /** Activated systemd service unit when kind === 'systemd-timer'. */
  serviceUnit?: string;
  enabled: boolean;
  status: JobStatus;
  isSystem: boolean;
  managedByUi: boolean;
  nextRunAt?: string;
  nextRunRelative?: string;
  lastRunAt?: string;
  lastRunRelative?: string;
  lastResult?: string;
  lastExitCode?: number;
  runningPid?: number;
  logFile?: string;
  scriptPath?: string;
  description?: string;
}

export interface JobsSnapshot {
  jobs: ManagedJob[];
  serverErrors: Record<string, string>;
  collectedAt: string;
  source: 'live' | 'demo';
}

export interface JobLogsResponse {
  jobId: string;
  lines: string[];
  source: 'journalctl' | 'logfile' | 'demo';
  logTarget?: string;
}

export interface JobScriptResponse {
  jobId: string;
  serverId: string;
  path: string;
  content: string;
  writable: boolean;
  exists: boolean;
  language: 'bash' | 'python' | 'sh' | 'node';
  source: 'live' | 'demo';
}

export interface JobScriptSaveRequest {
  serverId: string;
  path?: string;
  jobName?: string;
  cronId?: string;
  content: string;
  language?: 'bash' | 'python' | 'sh' | 'node';
}

export interface CreateJobRequest {
  serverId: string;
  name: string;
  schedule: string;
  command: string;
  scriptContent?: string;
  scriptLanguage?: 'bash' | 'python' | 'sh' | 'node';
  description?: string;
  logFile?: string;
  enabled?: boolean;
}

export interface UpdateJobRequest {
  name?: string;
  schedule?: string;
  command?: string;
  description?: string;
  logFile?: string;
  enabled?: boolean;
}

export type JobAction = 'trigger' | 'stop' | 'enable' | 'disable' | 'delete';

export interface JobActionRequest {
  serverId: string;
  kind: JobKind;
  target: string;
  action: JobAction;
}

export interface JobActionResult {
  ok: boolean;
  serverId: string;
  kind: JobKind;
  target: string;
  action: JobAction;
  message: string;
  demoMode?: boolean;
}

export interface EdgeAndroidTelemetry {
  batteryVoltageMv?: number;
  batteryCurrentMa?: number;
  batteryTempC?: number;
  batteryHealth?: string;
  rootGranted?: boolean;
  wakeLockActive?: boolean;
  tailscaleState?: string;
  syncthingRunning?: boolean;
  syncthingApiReachable?: boolean;
  beszelAgentRunning?: boolean;
  storage?: EdgeStorageStats;
}

export interface HostTelemetry {
  serverId: string;
  online: boolean;
  tailnetOnline?: boolean;
  tailnetEndpoint?: string;
  source: 'live' | 'demo' | 'fallback';
  lastUpdated: string;
  lastSeen?: string;
  connectionPath?: string;
  error?: string;
  uptime: string;
  loadAvg?: [number, number, number];
  cpuPercent: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  memoryPercent: number;
  swapUsedGb?: number;
  swapTotalGb?: number;
  diskUsedGb?: number;
  diskTotalGb?: number;
  diskPercent?: number;
  disks?: DiskMountHealth[];
  batteryPercent?: number;
  batteryStatus?: string;
  batteryHealthPercent?: number;
  batteryHealthLabel?: string;
  batteryCycles?: number;
  batteryVoltageMv?: number;
  temperatureC?: number;
  android?: EdgeAndroidTelemetry;
  healthChecks?: HostServiceCheck[];
  autoUpdate?: HostAutoUpdateStatus;
  containersRunning: number;
  containersTotal: number;
}

export type ServiceHealthState = 'healthy' | 'basic' | 'degraded' | 'unreachable' | 'offline';

export interface AppHealthStatus {
  appId: string;
  state: ServiceHealthState;
  reachable: boolean | null;
  statusCode?: number;
  latencyMs?: number;
  reason?: string;
  probeSource?: HealthProbeSource;
  checkedAt: string;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'symlink' | 'other';
  isDir?: boolean;
  size: number;
  modifiedAt: string;
  permissions?: string;
  linkTarget?: string;
}

export type FileTransportSource = 'local-fs' | 'sftp' | 'ssh' | 'demo';

export interface FileListResponse {
  serverId: string;
  path: string;
  parentPath: string | null;
  homePath?: string;
  entries: FileEntry[];
  source: FileTransportSource;
  /** True when the directory had more entries than the server returns in one listing. */
  truncated?: boolean;
  totalEntries?: number;
}

export interface FileReadResponse {
  serverId: string;
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  mimeType: string;
  isBinary: boolean;
  isImage: boolean;
  truncated: boolean;
  tooLargeToPreview?: boolean;
  previewLimitBytes?: number;
  isSensitive?: boolean;
  content?: string;
  source: FileTransportSource;
}

export interface AdGuardTopItem {
  name: string;
  count: number;
}

export interface AdGuardStatsSnapshot {
  appId: string;
  serverId: string;
  url: string;
  status: 'ok' | 'degraded' | 'auth-needed' | 'offline';
  summary: string;
  protectionEnabled?: boolean;
  running?: boolean;
  version?: string;
  dnsPort?: number;
  ratelimit?: number;
  ratelimitWarning?: string;
  totalQueries?: number;
  blockedFiltering?: number;
  blockedPercent?: number;
  replacedSafebrowsing?: number;
  replacedParental?: number;
  avgProcessingMs?: number;
  topQueriedDomains?: AdGuardTopItem[];
  topBlockedDomains?: AdGuardTopItem[];
  topClients?: AdGuardTopItem[];
  upstreamServers?: string[];
  dnsQueriesSeries?: number[];
  blockedSeries?: number[];
  updatedAt: string;
}

export interface SyncthingFolderStatus {
  id: string;
  label: string;
  state: string;
  completionPercent: number;
  needItems?: number;
  needBytes?: number;
  globalFiles?: number;
  localFiles?: number;
  path?: string;
}

export interface SyncthingDeviceStatus {
  deviceId: string;
  name: string;
  connected: boolean;
  address?: string;
  paused?: boolean;
  clientVersion?: string;
}

export interface SyncthingStatsSnapshot {
  appId?: string;
  serverId: string;
  nodeName: string;
  url?: string;
  status: 'ok' | 'degraded' | 'auth-needed' | 'offline';
  summary: string;
  myId?: string;
  version?: string;
  uptimeSec?: number;
  connectedDevices: number;
  totalDevices: number;
  overallCompletionPercent?: number;
  outOfSyncItems: number;
  folders: SyncthingFolderStatus[];
  devices: SyncthingDeviceStatus[];
  edgeSyncRunning?: boolean;
  edgeSyncTarget?: string;
  updatedAt: string;
}

export type DiagnosticCategory = 'dns-tailscale' | 'docker-network' | 'syncthing-edge' | 'host-health';
export type DiagnosticStatus = 'pass' | 'warn' | 'fail' | 'skipped';

export interface DiagnosticCheckResult {
  id: string;
  category: DiagnosticCategory;
  serverId?: string;
  serviceId?: string;
  title: string;
  status: DiagnosticStatus;
  summary: string;
  detail?: string;
  command?: string;
  output?: string;
  remediation?: string;
  latencyMs?: number;
  checkedAt: string;
}

export interface DiagnosticsReport {
  runId: string;
  mode: 'live' | 'demo';
  readOnly: boolean;
  startedAt: string;
  finishedAt: string;
  counts: {
    pass: number;
    warn: number;
    fail: number;
    skipped: number;
  };
  checks: DiagnosticCheckResult[];
}

export interface OverviewPayload {
  mode: 'live' | 'demo' | 'hybrid';
  timestamp: string;
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  discoveredApps?: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  adguard?: AdGuardStatsSnapshot;
  syncthing?: SyncthingStatsSnapshot;
  tailscalePeers: TailscaleLivePeer[];
}
