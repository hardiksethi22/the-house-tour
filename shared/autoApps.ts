import type {
  AppCategory,
  AppConfig,
  ContainerInfo,
  SanitizedServerConfig,
  ServerConfig,
} from './types.js';

export type ServerLike = Pick<
  ServerConfig | SanitizedServerConfig,
  'id' | 'name' | 'tailscaleIp' | 'lanIp' | 'metricsMode'
>;

export interface BuildAutoAppsOptions {
  selfPort?: number | string;
  includeInfraSidecars?: boolean;
  /** Previously discovered auto-apps to retain while their container still exists in a non-running state. */
  previousApps?: ReadonlyArray<AppConfig>;
}

const KNOWN_TITLES: Record<string, string> = {
  'the-house-tour': 'The House Tour',
  adguardhome: 'AdGuard Home',
  pihole: 'Pi-hole',
  uptimekuma: 'Uptime Kuma',
  'uptime-kuma': 'Uptime Kuma',
  vaultwarden: 'Vaultwarden',
  qbittorrent: 'qBittorrent',
  nextcloud: 'Nextcloud',
  openwebui: 'Open WebUI',
  'open-webui': 'Open WebUI',
  paperless: 'Paperless',
  homeassistant: 'Home Assistant',
  'home-assistant': 'Home Assistant',
  jellyseerr: 'Jellyseerr',
  overseerr: 'Overseerr',
  audiobookshelf: 'Audiobookshelf',
  portainer: 'Portainer',
  homepage: 'Homepage',
  n8n: 'n8n',
};

const NON_WEB_PORTS = new Set([
  20, 21, 22, 25, 53, 67, 68, 123, 465, 587, 853, 993, 995, 1883, 2375, 2376,
  3306, 5432, 6379, 6881, 7007, 9001, 11211, 22000, 21027, 27017, 51820,
]);

const PREFERRED_WEB_PORTS = new Set([
  80, 443, 3000, 3001, 3002, 3003, 5000, 5055, 5678, 7878, 8000, 8080, 8081,
  8083, 8085, 8086, 8088, 8090, 8096, 8123, 8384, 8443, 8888, 8989, 9000, 9090,
  9443, 9696,
]);

export function inferContainerCategoryAndIcon(
  name: string,
  image: string,
): { category: AppCategory; icon: string; accent: AppConfig['accent'] } {
  const hay = `${name} ${image}`.toLowerCase();
  if (/adguard|pihole|caddy|traefik|nginx|wireguard|tailscale|cloudflared|dns/.test(hay)) {
    return { category: 'network', icon: 'shield', accent: 'mint' };
  }
  if (/jellyfin|plex|emby|radarr|sonarr|prowlarr|seerr|overseerr|qbit|transmission|sabnzbd/.test(hay)) {
    return { category: 'media', icon: 'tv', accent: 'amber' };
  }
  if (/immich|nextcloud|owncloud|syncthing|paperless|filedrop/.test(hay)) {
    return { category: 'photos', icon: 'camera', accent: 'peach' };
  }
  if (/house-tour|beszel|dozzle|kuma|grafana|prometheus|portainer|wud|ntfy|loki|homepage/.test(hay)) {
    return { category: 'observability', icon: 'activity', accent: 'sky' };
  }
  return { category: 'productivity', icon: 'box', accent: 'lavender' };
}

export function isInfraSidecarContainer(name: string, image: string): boolean {
  const n = name.toLowerCase();
  const img = image.toLowerCase();
  if (
    /(?:^|[-_])(agent|exporter|sidecar|init)$/.test(n) ||
    /socket[-_]?proxy|dockerproxy/.test(n) ||
    /machine[-_]?learning$/.test(n) ||
    /-(postgres|pgvector|mysql|mariadb|mongo|redis|valkey|memcached|db)$/.test(n) ||
    /^(postgres|mysql|mariadb|mongo|redis|valkey|memcached|warp|gluetun|watchtower)$/.test(n)
  ) {
    return true;
  }
  if (
    /(?:^|\/)(postgres|pgvector|mysql|mariadb|mongo|redis|valkey|beszel-agent|dozzle.*agent|docker-socket-proxy|socket-proxy|warp)/.test(
      img,
    )
  ) {
    return true;
  }
  return false;
}

export function inferWebPort(ports: string[], fallbackSelfPort?: number): number | null {
  const publishedTcp: number[] = [];
  const privateTcp: number[] = [];

  for (const raw of ports) {
    const p = raw.trim();
    // Docker API format: "8083:80/tcp"
    const pub = p.match(/^(\d+):(\d+)(?:\/(tcp|udp))?$/i);
    if (pub) {
      if ((pub[3] || 'tcp').toLowerCase() !== 'tcp') continue;
      publishedTcp.push(Number(pub[1]));
      continue;
    }
    // Docker CLI format: "0.0.0.0:8083->80/tcp" or "[::]:8083->80/tcp"
    const cliPub = p.match(/(?:\]|[\d.]+):(\d+)->(\d+)(?:\/(tcp|udp))?$/i);
    if (cliPub) {
      if ((cliPub[3] || 'tcp').toLowerCase() !== 'tcp') continue;
      publishedTcp.push(Number(cliPub[1]));
      continue;
    }
    const priv = p.match(/^(\d+)(?:\/(tcp|udp))?$/i);
    if (priv && (priv[2] || 'tcp').toLowerCase() === 'tcp') {
      privateTcp.push(Number(priv[1]));
    }
  }

  const pickBest = (candidates: number[]): number | null => {
    const unique = Array.from(new Set(candidates)).filter((n) => n > 0 && n <= 65535);
    const webOnly = unique.filter((n) => !NON_WEB_PORTS.has(n));
    const pool = webOnly.length > 0 ? webOnly : [];
    for (const n of pool) {
      if (PREFERRED_WEB_PORTS.has(n)) return n;
    }
    return pool[0] ?? null;
  };

  const fromPublished = pickBest(publishedTcp);
  if (fromPublished) return fromPublished;

  if (fallbackSelfPort) return fallbackSelfPort;

  return pickBest(privateTcp);
}

export function formatContainerAppTitle(name: string): string {
  const key = name.trim().toLowerCase();
  if (KNOWN_TITLES[key]) return KNOWN_TITLES[key];
  return name
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function findContainerForApp(
  app: Pick<AppConfig, 'id' | 'serverId' | 'containerName'>,
  containers: ReadonlyArray<ContainerInfo>,
): ContainerInfo | undefined {
  const targetName = app.containerName?.trim().toLowerCase();
  const targetId = app.id.trim().toLowerCase();

  return containers.find((c) => {
    if (c.serverId !== app.serverId) return false;
    const cName = c.name.trim().toLowerCase();
    if (targetName && cName === targetName) return true;
    if (cName === targetId) return true;
    const normalizedAutoId = `auto-${c.serverId}-${cName.replace(/[^a-z0-9-]/g, '-')}`;
    return normalizedAutoId === targetId;
  });
}

export function isContainerMappedToApp(
  c: Pick<ContainerInfo, 'serverId' | 'name'>,
  apps: ReadonlyArray<Pick<AppConfig, 'id' | 'serverId' | 'containerName'>>,
): boolean {
  return apps.some(
    (a) =>
      a.serverId === c.serverId &&
      ((a.containerName && a.containerName.toLowerCase() === c.name.toLowerCase()) ||
        a.id.toLowerCase() === c.name.toLowerCase()),
  );
}

export function buildContainerYamlSnippet(
  c: ContainerInfo,
  server?: ServerLike,
  options?: BuildAutoAppsOptions,
): string {
  const inferred = inferContainerCategoryAndIcon(c.name, c.image);
  const isSelf =
    c.name.toLowerCase().includes('house-tour') ||
    c.image.toLowerCase().includes('the-house-tour');
  const selfPort = isSelf && options?.selfPort ? Number(options.selfPort) || undefined : undefined;
  const port = inferWebPort(c.ports, selfPort) || 8080;
  const scheme = port === 443 || port === 8443 || port === 9443 ? 'https' : 'http';
  const host = server?.tailscaleIp || 'YOUR_HOST_IP';

  return [
    `  - id: ${c.name.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
    `    name: ${formatContainerAppTitle(c.name)}`,
    `    description: ${c.image.split(':')[0] || c.name}`,
    `    category: ${inferred.category}`,
    `    nodeId: ${c.serverId}`,
    `    containerName: ${c.name}`,
    `    url: ${scheme}://${host}:${port}`,
    `    icon: ${inferred.icon}`,
  ].join('\n');
}

export function buildAutoDiscoveredApps(
  configuredApps: AppConfig[],
  containers: ContainerInfo[],
  servers: ServerLike[],
  options: BuildAutoAppsOptions = {},
): AppConfig[] {
  const serverById = new Map(servers.map((s) => [s.id, s]));
  const previousByKey = new Map<string, AppConfig>();
  for (const prev of options.previousApps ?? []) {
    if (!prev.containerName) continue;
    previousByKey.set(`${prev.serverId}:${prev.containerName.trim().toLowerCase()}`, prev);
  }
  const discovered: AppConfig[] = [];
  const seenIds = new Set(configuredApps.map((a) => a.id));

  for (const c of containers) {
    if (isContainerMappedToApp(c, configuredApps)) continue;
    if (!options.includeInfraSidecars && isInfraSidecarContainer(c.name, c.image)) continue;

    const server = serverById.get(c.serverId);
    if (!server) continue;

    const isSelf =
      c.name.toLowerCase().includes('house-tour') ||
      c.image.toLowerCase().includes('the-house-tour');
    const publishedElsewhere = new Set<number>();
    for (const other of containers) {
      if (other.serverId !== c.serverId || other.id === c.id) continue;
      for (const p of other.ports) {
        const m = p.match(/^(\d+):/) || p.match(/(?:\]|[\d.]+):(\d+)->/);
        if (m) publishedElsewhere.add(Number(m[1]));
      }
    }
    const candidateSelfPort =
      isSelf && options.selfPort ? Number(options.selfPort) || undefined : undefined;
    const selfPort =
      candidateSelfPort && !publishedElsewhere.has(candidateSelfPort)
        ? candidateSelfPort
        : undefined;
    const webPort = inferWebPort(c.ports, selfPort);
    const previousApp = previousByKey.get(`${c.serverId}:${c.name.trim().toLowerCase()}`);

    // Avoid generating broken HTTP cards for headless or non-web-port containers unless previously discovered.
    if (!webPort && !isSelf) {
      if (previousApp) {
        let prevId = previousApp.id;
        if (seenIds.has(prevId)) {
          prevId = `${prevId}-${c.id.slice(-4)}`;
        }
        seenIds.add(prevId);
        discovered.push({
          ...previousApp,
          id: prevId,
          containerName: c.name,
          autoDiscovered: true,
        });
      }
      continue;
    }

    if (!webPort && previousApp) {
      let prevId = previousApp.id;
      if (seenIds.has(prevId)) {
        prevId = `${prevId}-${c.id.slice(-4)}`;
      }
      seenIds.add(prevId);
      discovered.push({
        ...previousApp,
        id: prevId,
        containerName: c.name,
        autoDiscovered: true,
      });
      continue;
    }

    const inferred = inferContainerCategoryAndIcon(c.name, c.image);
    const port = webPort || selfPort;
    const scheme = port === 443 || port === 8443 || port === 9443 ? 'https' : 'http';
    const portSuffix = port ? `:${port}` : '';
    const hostAddr = server.tailscaleIp;

    let id = `auto-${c.serverId}-${c.name.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
    if (seenIds.has(id)) {
      id = `${id}-${c.id.slice(-4)}`;
    }
    seenIds.add(id);

    const imageRepo = c.image.split('@')[0]?.split(':')[0] || c.image;
    const isSelfDashboard = isSelf;
    const lowerName = c.name.toLowerCase();
    const lowerImg = imageRepo.toLowerCase();
    const autoInsightType: NonNullable<AppConfig['insightConfig']>['type'] | undefined =
      (lowerName === 'frigate' || /(?:^|\/)frigate$/.test(lowerImg)) && !lowerName.includes('notify')
        ? 'frigate'
        : lowerName === 'watchyourlan' || /(?:^|\/)watchyourlan$/.test(lowerImg)
          ? 'watchyourlan'
          : undefined;

    discovered.push({
      id,
      name: formatContainerAppTitle(c.name),
      description: isSelfDashboard
        ? 'Live homelab observability & mesh control dashboard'
        : `Auto-discovered container (${imageRepo})`,
      category: inferred.category,
      serverId: c.serverId,
      containerName: c.name,
      url: `${scheme}://${hostAddr}${portSuffix}`,
      ...(server.lanIp ? { altUrl: `${scheme}://${server.lanIp}${portSuffix}` } : {}),
      icon: isSelfDashboard ? 'layout-grid' : inferred.icon,
      accent: inferred.accent,
      ...(autoInsightType ? { insightConfig: { type: autoInsightType } } : {}),
      autoDiscovered: true,
    });
  }

  return discovered;
}
