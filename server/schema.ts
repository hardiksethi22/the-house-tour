import { z } from 'zod';
import type {
  AccentTone,
  AppCategory,
  AppConfig,
  BackdropTheme,
  FlowGroupConfig,
  HomelabConfig,
  MascotKind,
  ServerConfig,
  ServerDockerConfig,
} from '../shared/types.js';
import { hasScriptCapableScheme } from '../shared/url.js';
import { FindingIdSchema, IpAddressSchema, NodeIdSchema, PortSchema, TargetHostSchema } from './validation.js';

const LINK_SCHEME_MESSAGE = 'must be an http(s) URL; javascript:, data:, file: and blob: links are not allowed';
/** A URL that is rendered as a link or probed. Script-capable schemes are rejected. */
const LinkUrlSchema = z.string().refine((v) => !hasScriptCapableScheme(v), { message: LINK_SCHEME_MESSAGE });
const AbsoluteLinkUrlSchema = z.string().url().refine((v) => !hasScriptCapableScheme(v), {
  message: LINK_SCHEME_MESSAGE,
});

const ACCENT_ENUM = z.enum(['sky', 'peach', 'mint', 'lavender', 'rose', 'amber']);
const MASCOT_ENUM = z.enum(['cloud-chan', 'home-kun', 'pocket-bot']);
const CATEGORY_ENUM = z.enum(['media', 'photos', 'observability', 'productivity', 'network']);
const PLATFORM_ENUM = z.enum(['linux', 'android', 'edge-android']);
const METRICS_MODE_ENUM = z.enum(['ssh-linux', 'ssh-termux', 'local-linux']);
const DOCKER_MODE_ENUM = z.enum(['socket', 'tcp', 'ssh', 'none']);
const BACKDROP_ENUM = z.enum([
  'graphite',
  'obsidian',
  'warm-charcoal',
  'white',
  'midnight-glass',
  'sakura-night',
  'obsidian-slate',
]);
const HANDLE_ENUM = z.enum([
  'left',
  'left-top',
  'left-bottom',
  'right',
  'right-top',
  'right-bottom',
  'top',
  'bottom',
]);

const AppOrBrandSchema = z
  .object({
    name: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    subtitle: z.string().optional(),
    defaultBackdrop: BACKDROP_ENUM.optional(),
    defaultTheme: BACKDROP_ENUM.optional(),
    showMascots: z.boolean().optional(),
  })
  .optional();

const DockerObjectSchema = z.object({
  mode: DOCKER_MODE_ENUM,
  socketPath: z.string().optional(),
  host: z.string().optional(),
  port: z.coerce.number().int().positive().optional(),
});

const SshSchema = z.object({
  host: z.string().min(1),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().min(1),
  privateKeyPath: z.string().optional(),
  sshAlias: z.string().optional(),
  jumpHost: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
});

const ServerOrNodeSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    hostname: z.string().min(1).optional(),
    role: z.string().optional(),
    mascot: MASCOT_ENUM.optional(),
    icon: z.string().optional(),
    accent: ACCENT_ENUM.optional(),
    platform: PLATFORM_ENUM.optional(),
    os: z.string().optional(),
    arch: z.string().optional(),
    tailscaleIp: z.string().min(1).optional(),
    host: z.string().min(1).optional(),
    lanIp: z.string().optional(),
    sshUser: z.string().optional(),
    sshPort: z.coerce.number().int().min(1).max(65535).optional(),
    sshPrivateKeyPath: z.string().optional(),
    jumpHost: z.string().min(1).optional(),
    dockerEndpoint: z.string().optional(),
    mounts: z.array(z.string().min(1)).optional(),
    specs: z
      .object({
        cores: z.coerce.number().int().positive().default(2),
        cpuModel: z.string().default('Unknown CPU'),
        memoryGb: z.coerce.number().positive().default(4),
        diskGb: z.coerce.number().positive().optional(),
      })
      .optional(),
    docker: DockerObjectSchema.optional(),
    ssh: SshSchema.optional(),
    metricsMode: METRICS_MODE_ENUM.optional(),
    externalLinks: z
      .object({
        dozzleUrl: AbsoluteLinkUrlSchema.optional(),
        beszelUrl: AbsoluteLinkUrlSchema.optional(),
        portainerUrl: AbsoluteLinkUrlSchema.optional(),
        consoleUrl: AbsoluteLinkUrlSchema.optional(),
        consoleLabel: z.string().min(1).optional(),
        consoleIcon: z.string().min(1).optional(),
        casaosUrl: AbsoluteLinkUrlSchema.optional(),
      })
      .optional(),
  })
  .refine((n) => Boolean(n.tailscaleIp || n.host), {
    message: 'Server/node must define either "tailscaleIp" or "host"',
  });

const InsightTypeEnum = z.enum([
  'immich',
  'uptime-kuma',
  'jellyfin',
  'qbittorrent',
  'radarr',
  'sonarr',
  'prowlarr',
  'seerr',
  'wud',
  'beszel',
  'nextcloud',
  'vaultwarden',
  'n8n',
  'syncthing',
  'adguard',
  'dozzle',
  'frigate',
  'watchyourlan',
]);

const AppOrServiceSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    category: CATEGORY_ENUM.optional(),
    serverId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(),
    containerName: z.string().optional(),
    url: LinkUrlSchema.pipe(z.string().min(1)),
    altUrl: LinkUrlSchema.optional(),
    lanUrl: LinkUrlSchema.optional(),
    healthUrl: LinkUrlSchema.optional(),
    healthcheck: LinkUrlSchema.optional(),
    healthCheckStrategy: z.enum(['auto', 'http', 'docker', 'ssh-http']).optional(),
    icon: z.string().optional(),
    accent: ACCENT_ENUM.optional(),
    dozzleUrl: LinkUrlSchema.optional(),
    featured: z.boolean().optional(),
    widgetType: InsightTypeEnum.optional(),
    insightConfig: z
      .object({
        type: InsightTypeEnum,
        apiKeyEnv: z.string().optional(),
        apiKey: z.string().optional(),
        username: z.string().optional(),
        passwordEnv: z.string().optional(),
        statusSlug: z.string().optional(),
      })
      .optional(),
  })
  .refine((s) => Boolean(s.serverId || s.nodeId), {
    message: 'App/service must define either "serverId" or "nodeId"',
  });

const FlowNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  sublabel: z.string().optional(),
  kind: z.enum(['app', 'server', 'external', 'storage']),
  serverId: z.string().optional(),
  nodeId: z.string().optional(),
  appId: z.string().optional(),
  containerName: z.string().optional(),
  boundContainerId: z.string().optional(),
  url: LinkUrlSchema.optional(),
  icon: z.string().default('box'),
  accent: ACCENT_ENUM.optional(),
  x: z.coerce.number(),
  y: z.coerce.number(),
});

const FlowEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: HANDLE_ENUM.optional(),
  targetHandle: HANDLE_ENUM.optional(),
  label: z.string().optional(),
  labelOffsetX: z.coerce.number().optional(),
  labelOffsetY: z.coerce.number().optional(),
  stepPosition: z.coerce.number().optional(),
  stepOffset: z.coerce.number().optional(),
  animated: z.boolean().optional(),
  accent: ACCENT_ENUM.optional(),
});

const FlowGroupSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().default(''),
  nodes: z.array(FlowNodeSchema),
  edges: z.array(FlowEdgeSchema),
});

const TailscaleExpectedIsolationSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  fromNodeId: NodeIdSchema,
  targetHost: TargetHostSchema,
  port: PortSchema,
  protocol: z.literal('tcp').optional(),
  expect: z.enum(['allowed', 'blocked']),
  description: z.string().optional(),
});

const SecurityAuditNodeOverrideSchema = z.object({
  ignoreUfwInactive: z.boolean().optional(),
  ignoreUfwReason: z.string().optional(),
  isTermux: z.boolean().optional(),
  publicIp: IpAddressSchema.optional(),
  expectedClosedPublicPorts: z.array(PortSchema).optional(),
  expectedOpenPublicPorts: z.array(PortSchema).optional(),
  sshPort: PortSchema.optional(),
});

const SecurityAuditSchema = z.object({
  enabled: z.boolean().optional(),
  maxHistory: z.coerce.number().int().min(1).max(100).optional(),
  checks: z
    .object({
      firewall: z.boolean().optional(),
      ssh: z.boolean().optional(),
      listeners: z.boolean().optional(),
      docker: z.boolean().optional(),
      meshIsolation: z.boolean().optional(),
      publicExposure: z.boolean().optional(),
      externalProviders: z.boolean().optional(),
    })
    .optional(),
  nodeOverrides: z.record(z.string(), SecurityAuditNodeOverrideSchema).optional(),
  acceptedRisks: z
    .array(
      z.object({
        findingId: FindingIdSchema,
        reason: z.string().min(1),
        expiresAt: z.string().optional(),
      }),
    )
    .optional(),
  externalProviders: z
    .object({
      oci: z
        .object({
          enabled: z.boolean().optional(),
          region: z.string().optional(),
          compartmentId: z.string().optional(),
        })
        .optional(),
      jsonReportPath: z.string().optional(),
    })
    .optional(),
});

const RawConfigSchema = z
  .object({
    demoMode: z.boolean().optional(),
    pollIntervalMs: z.coerce.number().int().optional(),
    hostFsPrefix: z.string().trim().min(1).optional(),
    brand: AppOrBrandSchema,
    app: AppOrBrandSchema,
    integrations: z
      .object({
        dozzleUrl: LinkUrlSchema.optional(),
        beszelUrl: LinkUrlSchema.optional(),
        uptimeKumaUrl: LinkUrlSchema.optional(),
        portainerUrl: LinkUrlSchema.optional(),
        wudUrl: LinkUrlSchema.optional(),
        ntfyUrl: LinkUrlSchema.optional(),
        adguardUrl: LinkUrlSchema.optional(),
        syncthingUrl: LinkUrlSchema.optional(),
      })
      .optional(),
    servers: z.array(ServerOrNodeSchema).optional(),
    nodes: z.array(ServerOrNodeSchema).optional(),
    apps: z.array(AppOrServiceSchema).optional(),
    services: z.array(AppOrServiceSchema).optional(),
    flows: z.array(FlowGroupSchema).optional(),
    tailscale: z
      .object({
        tailnetName: z.string().optional(),
        sourceNodeId: NodeIdSchema.optional(),
        tailnet: z.string().min(1).optional(),
        policySource: z.enum(['none', 'local-file', 'tailscale-api']).optional(),
        policyPath: z.string().optional(),
        peers: z
          .array(
            z.object({
              id: z.string().min(1),
              name: z.string().min(1),
              tailscaleIp: z.string().min(1),
              os: z.string(),
              role: z.string().default('Mesh peer'),
              lanIp: z.string().optional(),
              exposedPorts: z.array(z.string()).optional(),
              accent: ACCENT_ENUM.optional(),
            }),
          )
          .default([]),
        routes: z
          .array(
            z.object({
              id: z.string().min(1),
              from: z.string(),
              to: z.string(),
              protocol: z.string(),
              purpose: z.string(),
              accent: ACCENT_ENUM.optional(),
            }),
          )
          .default([]),
        topology: FlowGroupSchema.optional(),
        expectedIsolation: z.array(TailscaleExpectedIsolationSchema).optional(),
      })
      .optional(),
    securityAudit: SecurityAuditSchema.optional(),
  })
  .refine(
    (c) => (Array.isArray(c.servers) && c.servers.length > 0) || (Array.isArray(c.nodes) && c.nodes.length > 0),
    { message: 'Configuration must define at least one entry in "nodes" or "servers"' },
  );

function parseDockerEndpoint(endpoint?: string): ServerDockerConfig {
  if (!endpoint || endpoint.trim() === '' || endpoint.trim() === 'none') {
    return { mode: 'none' };
  }
  const trimmed = endpoint.trim();
  if (trimmed === 'ssh') return { mode: 'ssh' };
  if (trimmed.startsWith('unix://') || trimmed.startsWith('/')) {
    return { mode: 'socket', socketPath: trimmed.replace(/^unix:\/\//, '') };
  }
  try {
    const normalized = trimmed.includes('://') ? trimmed : `tcp://${trimmed}`;
    const parsed = new URL(normalized);
    return {
      mode: 'tcp',
      host: parsed.hostname,
      port: Number(parsed.port) || 2375,
    };
  } catch {
    return { mode: 'tcp', host: trimmed, port: 2375 };
  }
}

/** Enough to fix several mistakes per restart without flooding the log. */
const MAX_REPORTED_CONFIG_ISSUES = 10;

export function validateAndNormalizeConfig(
  rawParsed: unknown,
  configPath: string,
  demoMode: boolean,
): HomelabConfig {
  const parsedRes = RawConfigSchema.safeParse(rawParsed);
  if (!parsedRes.success) {
    const all = parsedRes.error.issues;
    const shown = all
      .slice(0, MAX_REPORTED_CONFIG_ISSUES)
      .map((i) => `\n  - ${i.path.join('.') || 'root'}: ${i.message}`)
      .join('');
    const more = all.length > MAX_REPORTED_CONFIG_ISSUES ? `\n  …and ${all.length - MAX_REPORTED_CONFIG_ISSUES} more` : '';
    throw new Error(`Invalid configuration in ${configPath}:${shown}${more}`);
  }

  const parsed = parsedRes.data;
  const brandSrc = parsed.app || parsed.brand;
  const rawNodes = parsed.nodes ?? parsed.servers ?? [];
  const rawServices = parsed.services ?? parsed.apps ?? [];

  const accCycle: AccentTone[] = ['sky', 'peach', 'mint', 'lavender', 'rose', 'amber'];
  const mascotCycle: MascotKind[] = ['cloud-chan', 'home-kun', 'pocket-bot'];

  const servers: ServerConfig[] = rawNodes.map((n, idx) => {
    const tailscaleIp = n.tailscaleIp || n.host!;
    const jumpHost = n.ssh?.jumpHost || n.jumpHost;
    const ssh = n.ssh
      ? {
          ...n.ssh,
          port: n.ssh.port ?? n.sshPort,
          ...(jumpHost ? { jumpHost } : {}),
        }
      : n.sshUser
        ? {
            host: tailscaleIp,
            port: n.sshPort ?? 22,
            username: n.sshUser,
            privateKeyPath: n.sshPrivateKeyPath,
            ...(jumpHost ? { jumpHost } : {}),
            enabled: true,
          }
        : undefined;

    const docker: ServerDockerConfig = n.docker
      ? n.docker
      : n.dockerEndpoint
        ? parseDockerEndpoint(n.dockerEndpoint)
        : { mode: 'none' };

    const inferredPlatform =
      n.platform || (n.metricsMode === 'ssh-termux' ? 'edge-android' : 'linux');
    const inferredMetricsMode =
      n.metricsMode ||
      (inferredPlatform === 'android' || inferredPlatform === 'edge-android'
        ? 'ssh-termux'
        : ssh
          ? 'ssh-linux'
          : 'local-linux');

    const externalLinks = n.externalLinks
      ? {
          ...n.externalLinks,
          consoleUrl: n.externalLinks.consoleUrl || n.externalLinks.casaosUrl,
          consoleLabel:
            n.externalLinks.consoleLabel || (n.externalLinks.casaosUrl ? 'CasaOS' : 'Console'),
          consoleIcon: n.externalLinks.consoleIcon || 'layout-grid',
        }
      : undefined;

    return {
      id: n.id,
      name: n.name,
      hostname: n.hostname || n.name,
      role: n.role || 'Homelab Node',
      mascot: n.mascot || mascotCycle[idx % mascotCycle.length],
      accent: n.accent || accCycle[idx % accCycle.length],
      platform: inferredPlatform,
      os: n.os || 'Linux',
      arch: n.arch || 'x86_64',
      tailscaleIp,
      lanIp: n.lanIp,
      specs: n.specs || { cores: 2, cpuModel: 'Unknown CPU', memoryGb: 4 },
      docker,
      ssh,
      metricsMode: inferredMetricsMode,
      mounts: n.mounts,
      externalLinks,
    };
  });

  const apps: AppConfig[] = rawServices.map((s, idx) => ({
    id: s.id,
    name: s.name,
    description: s.description || s.name,
    category: (s.category || 'productivity') as AppCategory,
    serverId: s.serverId || s.nodeId!,
    containerName: s.containerName,
    url: s.url,
    altUrl: s.altUrl || s.lanUrl,
    healthUrl: s.healthUrl || s.healthcheck,
    healthCheckStrategy: s.healthCheckStrategy,
    icon: s.icon || 'box',
    accent: s.accent || accCycle[idx % accCycle.length],
    dozzleUrl: s.dozzleUrl,
    featured: s.featured,
    insightConfig: s.insightConfig
      ? s.insightConfig
      : s.widgetType
        ? { type: s.widgetType }
        : undefined,
  }));

  const flows: FlowGroupConfig[] = (parsed.flows || []).map((f) => ({
    id: f.id,
    label: f.label,
    description: f.description || '',
    nodes: f.nodes.map((node) => ({
      ...node,
      serverId: node.serverId || node.nodeId,
      containerName: node.containerName || node.boundContainerId,
    })),
    edges: f.edges,
  }));

  return {
    demoMode,
    pollIntervalMs: Math.max(3000, Number(parsed.pollIntervalMs) || 15000),
    hostFsPrefix: parsed.hostFsPrefix,
    brand: {
      name: brandSrc?.title || brandSrc?.name || 'Homelab Control',
      subtitle: brandSrc?.subtitle || 'Studio Mesh Control',
      defaultBackdrop: (brandSrc?.defaultTheme || brandSrc?.defaultBackdrop || 'graphite') as BackdropTheme,
      showMascots: brandSrc?.showMascots ?? true,
    },
    integrations: parsed.integrations || {},
    servers,
    apps,
    flows,
    tailscale: parsed.tailscale
      ? {
          ...parsed.tailscale,
          policySource: parsed.tailscale.policySource ?? 'none',
        }
      : undefined,
    securityAudit: parsed.securityAudit,
  };
}
