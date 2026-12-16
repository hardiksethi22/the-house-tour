import type {
  AccentTone,
  AppConfig,
  IntegrationsConfig,
  SanitizedTailscaleConfig,
} from '../../../shared/types';

export type IntegrationSecretKey =
  | 'IMMICH_API_KEY'
  | 'JELLYFIN_API_KEY'
  | 'RADARR_API_KEY'
  | 'SONARR_API_KEY'
  | 'PROWLARR_API_KEY'
  | 'SEERR_API_KEY'
  | 'BESZEL_EMAIL'
  | 'BESZEL_PASSWORD'
  | 'QBIT_USERNAME'
  | 'QBIT_PASSWORD'
  | 'UPTIME_KUMA_SLUG'
  | 'WUD_USERNAME'
  | 'WUD_PASSWORD'
  | 'TAILSCALE_API_KEY'
  | 'ADGUARD_USERNAME'
  | 'ADGUARD_PASSWORD'
  | 'SYNCTHING_API_KEY';

export type IntegrationGroupId =
  | 'immich'
  | 'jellyfin'
  | 'radarr'
  | 'sonarr'
  | 'prowlarr'
  | 'seerr'
  | 'beszel'
  | 'qbittorrent'
  | 'uptime-kuma'
  | 'wud'
  | 'tailscale'
  | 'adguard'
  | 'syncthing';

export interface IntegrationSecretField {
  key: IntegrationSecretKey;
  label: string;
  placeholder: string;
  secret: boolean;
  hint?: string;
}

export interface IntegrationSecretGroup {
  id: IntegrationGroupId;
  name: string;
  description: string;
  icon: string;
  accent: AccentTone;
  primaryKey: IntegrationSecretKey;
  fields: ReadonlyArray<IntegrationSecretField>;
}

export interface IntegrationSecretMeta {
  group: IntegrationSecretGroup;
  field: IntegrationSecretField;
  primaryKey: IntegrationSecretKey;
}

export interface OrderedIntegrationGroup {
  group: IntegrationSecretGroup;
  activeInStack: boolean;
}

export const INTEGRATION_SECRET_GROUPS: ReadonlyArray<IntegrationSecretGroup> = [
  {
    id: 'immich',
    name: 'Immich',
    description: 'Photo, video & library usage statistics via /api/server/statistics.',
    icon: 'camera',
    accent: 'peach',
    primaryKey: 'IMMICH_API_KEY',
    fields: [
      {
        key: 'IMMICH_API_KEY',
        label: 'Immich API Key',
        placeholder: 'Paste Immich API key...',
        secret: true,
        hint: 'Used in x-api-key header for library photo/video counts.',
      },
    ],
  },
  {
    id: 'jellyfin',
    name: 'Jellyfin',
    description: 'Movie, series, episode & active stream session telemetry.',
    icon: 'tv',
    accent: 'lavender',
    primaryKey: 'JELLYFIN_API_KEY',
    fields: [
      {
        key: 'JELLYFIN_API_KEY',
        label: 'Jellyfin API Key',
        placeholder: 'Paste Jellyfin API token...',
        secret: true,
        hint: 'Enables /Items/Counts and active /Sessions stream counts.',
      },
    ],
  },
  {
    id: 'radarr',
    name: 'Radarr',
    description: 'Movie collection completion, disk footprint & queue count.',
    icon: 'film',
    accent: 'amber',
    primaryKey: 'RADARR_API_KEY',
    fields: [
      {
        key: 'RADARR_API_KEY',
        label: 'Radarr API Key',
        placeholder: 'Paste Radarr API key...',
        secret: true,
      },
    ],
  },
  {
    id: 'sonarr',
    name: 'Sonarr',
    description: 'Series, downloaded episodes, queue depth & library size.',
    icon: 'clapperboard',
    accent: 'sky',
    primaryKey: 'SONARR_API_KEY',
    fields: [
      {
        key: 'SONARR_API_KEY',
        label: 'Sonarr API Key',
        placeholder: 'Paste Sonarr API key...',
        secret: true,
      },
    ],
  },
  {
    id: 'prowlarr',
    name: 'Prowlarr',
    description: 'Active indexer count & indexer health telemetry.',
    icon: 'search',
    accent: 'peach',
    primaryKey: 'PROWLARR_API_KEY',
    fields: [
      {
        key: 'PROWLARR_API_KEY',
        label: 'Prowlarr API Key',
        placeholder: 'Paste Prowlarr API key...',
        secret: true,
      },
    ],
  },
  {
    id: 'seerr',
    name: 'Jellyseerr / Overseerr',
    description: 'Pending & available media request counters.',
    icon: 'sparkles',
    accent: 'lavender',
    primaryKey: 'SEERR_API_KEY',
    fields: [
      {
        key: 'SEERR_API_KEY',
        label: 'Seerr API Key',
        placeholder: 'Paste Jellyseerr / Overseerr API key...',
        secret: true,
      },
    ],
  },
  {
    id: 'beszel',
    name: 'Beszel',
    description: 'PocketBase hub authentication for node CPU/RAM fallback & systems count.',
    icon: 'activity',
    accent: 'sky',
    primaryKey: 'BESZEL_EMAIL',
    fields: [
      {
        key: 'BESZEL_EMAIL',
        label: 'Beszel Email',
        placeholder: 'admin@example.com',
        secret: false,
      },
      {
        key: 'BESZEL_PASSWORD',
        label: 'Beszel Password',
        placeholder: 'Enter Beszel account password...',
        secret: true,
      },
    ],
  },
  {
    id: 'qbittorrent',
    name: 'qBittorrent',
    description: 'Authenticated WebUI transfer speed telemetry (download / upload).',
    icon: 'download',
    accent: 'mint',
    primaryKey: 'QBIT_USERNAME',
    fields: [
      {
        key: 'QBIT_USERNAME',
        label: 'qBittorrent Username',
        placeholder: 'admin',
        secret: false,
      },
      {
        key: 'QBIT_PASSWORD',
        label: 'qBittorrent Password',
        placeholder: 'Enter qBittorrent password...',
        secret: true,
      },
    ],
  },
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Public status page slug for monitor heartbeats & average ping.',
    icon: 'heart-pulse',
    accent: 'mint',
    primaryKey: 'UPTIME_KUMA_SLUG',
    fields: [
      {
        key: 'UPTIME_KUMA_SLUG',
        label: 'Status Page Slug',
        placeholder: 'homelab',
        secret: false,
        hint: 'Matches the public status page slug configured in Uptime Kuma.',
      },
    ],
  },
  {
    id: 'wud',
    name: 'What’s Up Docker (WUD)',
    description: 'Basic Auth credentials for container update feeds & watched counts.',
    icon: 'arrow-up-circle',
    accent: 'amber',
    primaryKey: 'WUD_USERNAME',
    fields: [
      {
        key: 'WUD_USERNAME',
        label: 'WUD Username',
        placeholder: 'wud-admin',
        secret: false,
      },
      {
        key: 'WUD_PASSWORD',
        label: 'WUD Password',
        placeholder: 'Enter WUD password...',
        secret: true,
      },
    ],
  },
  {
    id: 'tailscale',
    name: 'Tailscale API',
    description: 'Optional Tailscale REST API key for tailnet peer discovery & ACL policy sync.',
    icon: 'globe',
    accent: 'mint',
    primaryKey: 'TAILSCALE_API_KEY',
    fields: [
      {
        key: 'TAILSCALE_API_KEY',
        label: 'Tailscale API Key',
        placeholder: 'tskey-api-...',
        secret: true,
        hint: 'Used when policySource is tailscale-api or for Tailnet REST peer lookup.',
      },
    ],
  },
  {
    id: 'adguard',
    name: 'AdGuard Home',
    description: 'DNS queries, adblock ratio, latency & rate-limit safety via /control/stats.',
    icon: 'shield',
    accent: 'mint',
    primaryKey: 'ADGUARD_USERNAME',
    fields: [
      {
        key: 'ADGUARD_USERNAME',
        label: 'AdGuard Username',
        placeholder: 'admin',
        secret: false,
      },
      {
        key: 'ADGUARD_PASSWORD',
        label: 'AdGuard Password',
        placeholder: 'Enter AdGuard WebUI password...',
        secret: true,
      },
    ],
  },
  {
    id: 'syncthing',
    name: 'Syncthing',
    description: 'Folder completion %, out-of-sync queue & peer connectivity via X-API-Key.',
    icon: 'refresh-cw',
    accent: 'sky',
    primaryKey: 'SYNCTHING_API_KEY',
    fields: [
      {
        key: 'SYNCTHING_API_KEY',
        label: 'Syncthing API Key',
        placeholder: 'Paste Syncthing REST API key...',
        secret: true,
        hint: 'Sent in X-API-Key header to :8384/rest/* endpoints.',
      },
    ],
  },
];

const GROUP_BY_ID = new Map<string, IntegrationSecretGroup>(
  INTEGRATION_SECRET_GROUPS.map((group) => [group.id, group]),
);

const FIELD_BY_KEY = new Map<
  string,
  { group: IntegrationSecretGroup; field: IntegrationSecretField }
>();

for (const group of INTEGRATION_SECRET_GROUPS) {
  for (const field of group.fields) {
    FIELD_BY_KEY.set(field.key, { group, field });
  }
}

/**
 * Resolves either an `insightConfig.type` / `'tailscale'` identifier or an `ALLOWED_SECRET_KEYS`
 * key name to its matching service group and primary/matched secret field metadata.
 */
export function getIntegrationSecretMeta(typeOrKey?: string | null): IntegrationSecretMeta | null {
  const raw = typeOrKey?.trim();
  if (!raw) return null;

  const byKey = FIELD_BY_KEY.get(raw.toUpperCase());
  if (byKey) {
    return {
      group: byKey.group,
      field: byKey.field,
      primaryKey: byKey.group.primaryKey,
    };
  }

  const byGroup = GROUP_BY_ID.get(raw.toLowerCase());
  if (byGroup) {
    return {
      group: byGroup,
      field: byGroup.fields[0],
      primaryKey: byGroup.primaryKey,
    };
  }

  return null;
}

/**
 * Resolves an app's `insightConfig.type` (or `'tailscale'`) to its primary secret key,
 * returning `undefined` for services that do not require configured credentials.
 */
export function getSecretKeyForInsightType(
  insightType?: string | null,
): IntegrationSecretKey | undefined {
  return getIntegrationSecretMeta(insightType)?.primaryKey;
}

export interface StackIntegrationHints {
  apps: ReadonlyArray<Pick<AppConfig, 'insightConfig'>>;
  integrations?: IntegrationsConfig;
  tailscale?: SanitizedTailscaleConfig;
}

/**
 * Orders integration secret groups so services actively configured in the user's stack
 * (`config.apps`, `config.integrations`, `config.tailscale`) appear first.
 */
export function orderIntegrationGroupsForConfig(
  config: StackIntegrationHints,
): OrderedIntegrationGroup[] {
  const activeIds = new Set<string>();

  for (const app of config.apps) {
    const type = app.insightConfig?.type;
    if (type && GROUP_BY_ID.has(type)) {
      activeIds.add(type);
    }
  }

  if (config.integrations?.beszelUrl) activeIds.add('beszel');
  if (config.integrations?.uptimeKumaUrl) activeIds.add('uptime-kuma');
  if (config.integrations?.wudUrl) activeIds.add('wud');
  if (config.integrations?.adguardUrl) activeIds.add('adguard');
  if (config.integrations?.syncthingUrl) activeIds.add('syncthing');
  if (config.tailscale) activeIds.add('tailscale');

  const active: OrderedIntegrationGroup[] = [];
  const other: OrderedIntegrationGroup[] = [];

  for (const group of INTEGRATION_SECRET_GROUPS) {
    if (activeIds.has(group.id)) {
      active.push({ group, activeInStack: true });
    } else {
      other.push({ group, activeInStack: false });
    }
  }

  return [...active, ...other];
}
