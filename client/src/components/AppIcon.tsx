import React from 'react';
import {
  Activity,
  ArrowUpCircle,
  BarChart2,
  Bell,
  Box,
  CalendarClock,
  Camera,
  Clapperboard,
  Cloud,
  Cpu,
  Download,
  Film,
  Globe,
  HardDrive,
  HeartPulse,
  LayoutGrid,
  Lock,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Share2,
  Shield,
  Smartphone,
  Sparkles,
  Terminal,
  Tv,
  UploadCloud,
  Workflow,
  Zap,
} from 'lucide-react';
import type { AccentTone } from '../../../shared/types';

import adguardHomeSvg from '../assets/icons/adguard-home.svg';
import beszelSvg from '../assets/icons/beszel.svg';
import caddySvg from '../assets/icons/caddy.svg';
import dozzleSvg from '../assets/icons/dozzle.svg';
import immichSvg from '../assets/icons/immich.svg';
import jellyfinSvg from '../assets/icons/jellyfin.svg';
import n8nSvg from '../assets/icons/n8n.svg';
import nextcloudSvg from '../assets/icons/nextcloud.svg';
import ntfySvg from '../assets/icons/ntfy.svg';
import portainerSvg from '../assets/icons/portainer.svg';
import prowlarrSvg from '../assets/icons/prowlarr.svg';
import qbittorrentSvg from '../assets/icons/qbittorrent.svg';
import radarrSvg from '../assets/icons/radarr.svg';
import seerrSvg from '../assets/icons/seerr.svg';
import sonarrSvg from '../assets/icons/sonarr.svg';
import syncthingSvg from '../assets/icons/syncthing.svg';
import uptimeKumaSvg from '../assets/icons/uptime-kuma.svg';
import vaultwardenSvg from '../assets/icons/vaultwarden.svg';
import whatsUpDockerSvg from '../assets/icons/whats-up-docker.svg';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  tv: Tv,
  sparkles: Sparkles,
  film: Film,
  clapperboard: Clapperboard,
  search: Search,
  download: Download,
  camera: Camera,
  cloud: Cloud,
  'refresh-cw': RefreshCw,
  'upload-cloud': UploadCloud,
  'scroll-text': ScrollText,
  activity: Activity,
  'heart-pulse': HeartPulse,
  box: Box,
  'arrow-up-circle': ArrowUpCircle,
  bell: Bell,
  lock: Lock,
  workflow: Workflow,
  globe: Globe,
  shield: Shield,
  cpu: Cpu,
  'hard-drive': HardDrive,
  'layout-grid': LayoutGrid,
  smartphone: Smartphone,
  server: Server,
  terminal: Terminal,
  'share-2': Share2,
  'bar-chart-2': BarChart2,
  container: Box,
  zap: Zap,
  'calendar-clock': CalendarClock,
};

interface BrandIconMeta {
  src: string;
  tint: string;
  /** True for monochrome dark marks (Vaultwarden) rendered as crisp white on a tinted squircle. */
  invertOnTile?: boolean;
  surface?: 'glass' | 'tinted';
  scaleClass?: string;
}

/**
 * Bundled official vector marks (Homarr Labs dashboard-icons / Simple Icons) rendered as isolated
 * <img> URLs so SVG gradient IDs and .st* classes never collide. Used first so known apps stay
 * crisp in dark/light themes, when stopped/unreachable, behind auth walls, and in demo mode.
 */
const BRAND_ICONS: Record<string, BrandIconMeta> = {
  jellyfin: { src: jellyfinSvg, tint: '#7b6cff', surface: 'glass', scaleClass: 'h-[66%] w-[66%]' },
  seerr: { src: seerrSvg, tint: '#8b6cf6', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  radarr: { src: radarrSvg, tint: '#e8b33c', surface: 'glass', scaleClass: 'h-[66%] w-[66%]' },
  sonarr: { src: sonarrSvg, tint: '#38bdf8', surface: 'glass', scaleClass: 'h-[68%] w-[68%]' },
  prowlarr: { src: prowlarrSvg, tint: '#ea7a3d', surface: 'glass', scaleClass: 'h-[68%] w-[68%]' },
  qbittorrent: { src: qbittorrentSvg, tint: '#4e93ef', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  immich: { src: immichSvg, tint: '#ec6090', surface: 'glass', scaleClass: 'h-[68%] w-[68%]' },
  nextcloud: { src: nextcloudSvg, tint: '#3784c9', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  syncthing: { src: syncthingSvg, tint: '#2cb3e6', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  'uptime-kuma': { src: uptimeKumaSvg, tint: '#5cdd8b', surface: 'glass', scaleClass: 'h-[68%] w-[68%]' },
  beszel: { src: beszelSvg, tint: '#747bff', surface: 'glass', scaleClass: 'h-[62%] w-[62%]' },
  dozzle: { src: dozzleSvg, tint: '#f5b025', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  portainer: { src: portainerSvg, tint: '#3b82f6', surface: 'glass', scaleClass: 'h-[64%] w-[64%]' },
  wud: { src: whatsUpDockerSvg, tint: '#4aa8e0', surface: 'glass', scaleClass: 'h-[70%] w-[70%]' },
  ntfy: { src: ntfySvg, tint: '#3ba58a', surface: 'glass', scaleClass: 'h-[72%] w-[72%]' },
  vaultwarden: {
    src: vaultwardenSvg,
    tint: '#3b6ef5',
    invertOnTile: true,
    surface: 'tinted',
    scaleClass: 'h-[60%] w-[60%]',
  },
  n8n: { src: n8nSvg, tint: '#ea4b71', surface: 'glass', scaleClass: 'h-[74%] w-[74%]' },
  caddy: { src: caddySvg, tint: '#249ad2', surface: 'glass', scaleClass: 'h-[66%] w-[66%]' },
  adguard: { src: adguardHomeSvg, tint: '#55be7e', surface: 'glass', scaleClass: 'h-[66%] w-[66%]' },
};

const APP_KEY_TO_BRAND: Record<string, string> = {
  jellyfin: 'jellyfin',
  seerr: 'seerr',
  overseerr: 'seerr',
  jellyseerr: 'seerr',
  radarr: 'radarr',
  sonarr: 'sonarr',
  prowlarr: 'prowlarr',
  qbittorrent: 'qbittorrent',
  immich: 'immich',
  'immich-server': 'immich',
  nextcloud: 'nextcloud',
  syncthing: 'syncthing',
  'uptime-kuma': 'uptime-kuma',
  uptimekuma: 'uptime-kuma',
  beszel: 'beszel',
  dozzle: 'dozzle',
  portainer: 'portainer',
  wud: 'wud',
  'whats-up-docker': 'wud',
  whatsupdocker: 'wud',
  ntfy: 'ntfy',
  vaultwarden: 'vaultwarden',
  n8n: 'n8n',
  caddy: 'caddy',
  'caddy-oci': 'caddy',
  adguard: 'adguard',
  adguardhome: 'adguard',
  'adguard-home': 'adguard',
};

const SLUG_TO_BRAND: Record<string, string> = {
  'heart-pulse': 'uptime-kuma',
  'bar-chart-2': 'beszel',
  container: 'portainer',
  'arrow-up-circle': 'wud',
  'scroll-text': 'dozzle',
};

/** Live-fetched icons whose upstream artwork is monochrome black on transparent. */
const LIVE_ICON_META: Record<string, { tint: string; invertOnTile?: boolean }> = {
  frigate: { tint: '#3b82f7', invertOnTile: true },
};

/** Subtle brand ambient tints for squircle rims and fallback Lucide glyphs. */
const GENERIC_APP_TINTS: Record<string, string> = {
  filedrop: '#ec8c52',
  termix: '#4f94ea',
  hermes: '#9b7ef2',
  'the-house-tour': '#42b89a',
  'upload-cloud': '#ec8c52',
  terminal: '#4f94ea',
  zap: '#9b7ef2',
  'layout-grid': '#42b89a',
  server: '#5e8bd9',
  termux: '#42b89a',
};

interface LiveAppIconsContextValue {
  enabled: boolean;
  knownAppIds: ReadonlySet<string>;
  iconVersions: Readonly<Record<string, string>>;
}

const EMPTY_APP_IDS: ReadonlySet<string> = new Set();
const EMPTY_VERSIONS: Readonly<Record<string, string>> = {};

const LiveAppIconsContext = React.createContext<LiveAppIconsContextValue>({
  enabled: false,
  knownAppIds: EMPTY_APP_IDS,
  iconVersions: EMPTY_VERSIONS,
});

export interface LiveAppIconsProviderProps {
  enabled: boolean;
  knownAppIds?: ReadonlySet<string>;
  iconVersions?: Readonly<Record<string, string>>;
  children: React.ReactNode;
}

/** Enables live `/api/apps/:appId/icon` fetching for apps without a bundled SVG mark. */
export const LiveAppIconsProvider: React.FC<LiveAppIconsProviderProps> = ({
  enabled,
  knownAppIds = EMPTY_APP_IDS,
  iconVersions = EMPTY_VERSIONS,
  children,
}) => {
  const value = React.useMemo(
    () => ({ enabled, knownAppIds, iconVersions }),
    [enabled, knownAppIds, iconVersions],
  );
  return <LiveAppIconsContext.Provider value={value}>{children}</LiveAppIconsContext.Provider>;
};

const useLiveIconSrc = (appId?: string, hasBundled?: boolean): string | null => {
  const { enabled, knownAppIds, iconVersions } = React.useContext(LiveAppIconsContext);
  if (hasBundled || !enabled || !appId || !knownAppIds.has(appId)) return null;
  const ver = iconVersions[appId];
  const base = `/api/apps/${encodeURIComponent(appId)}/icon`;
  return ver ? `${base}?v=${encodeURIComponent(ver)}` : base;
};

function normalizeLookupKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function lookupMappedKey<T>(raw: string | undefined, map: Record<string, T>): T | undefined {
  if (!raw) return undefined;
  const key = normalizeLookupKey(raw);
  if (map[key] !== undefined) return map[key];
  if (key.startsWith('auto-')) {
    const parts = key.split('-');
    // Auto-discovered IDs look like `auto-<serverId>-<containerName>`; try trailing suffixes
    // from longest to shortest (skipping `auto`) so `auto-home-ts-uptime-kuma` matches `uptime-kuma`.
    for (let i = 2; i < parts.length; i++) {
      const tail = parts.slice(i).join('-');
      if (map[tail] !== undefined) return map[tail];
    }
  }
  return undefined;
}

function matchBrandKey(raw?: string): string | undefined {
  return lookupMappedKey(raw, APP_KEY_TO_BRAND);
}

function liveIconMetaFor(
  appId?: string,
  name?: string,
  containerName?: string,
): { tint: string; invertOnTile?: boolean } | undefined {
  return (
    lookupMappedKey(appId, LIVE_ICON_META) ||
    lookupMappedKey(containerName, LIVE_ICON_META) ||
    lookupMappedKey(name, LIVE_ICON_META)
  );
}

const brandKeyFor = (
  appId?: string,
  name?: string,
  containerName?: string,
  insightType?: string,
): string | undefined => {
  const direct =
    matchBrandKey(appId) ||
    matchBrandKey(containerName) ||
    matchBrandKey(insightType);
  if (direct && BRAND_ICONS[direct]) return direct;
  if (name) {
    const slug = normalizeLookupKey(name);
    if (SLUG_TO_BRAND[slug] && BRAND_ICONS[SLUG_TO_BRAND[slug]]) return SLUG_TO_BRAND[slug];
    if (APP_KEY_TO_BRAND[slug] && BRAND_ICONS[APP_KEY_TO_BRAND[slug]]) return APP_KEY_TO_BRAND[slug];
  }
  return undefined;
};

export const getBrandTint = (
  appId?: string,
  name?: string,
  containerName?: string,
  insightType?: string,
): string | null => {
  const brandKey = brandKeyFor(appId, name, containerName, insightType);
  if (brandKey && BRAND_ICONS[brandKey]) return BRAND_ICONS[brandKey].tint;
  const liveMeta = liveIconMetaFor(appId, name, containerName);
  if (liveMeta) return liveMeta.tint;
  if (appId) {
    const key = normalizeLookupKey(appId);
    if (GENERIC_APP_TINTS[key]) return GENERIC_APP_TINTS[key];
  }
  if (name) {
    const slug = normalizeLookupKey(name);
    if (GENERIC_APP_TINTS[slug]) return GENERIC_APP_TINTS[slug];
  }
  return null;
};

export interface AppIconProps {
  name: string;
  appId?: string;
  containerName?: string;
  insightType?: string;
  className?: string;
}

/**
 * Renders the app's crisp bundled SVG when available, otherwise its live icon proxied from
 * `/api/apps/:appId/icon` (with disk-cache persistence on the server), falling back to Lucide.
 */
export const AppIcon: React.FC<AppIconProps> = ({
  name,
  appId,
  containerName,
  insightType,
  className = 'w-4 h-4',
}) => {
  const brandKey = brandKeyFor(appId, name, containerName, insightType);
  const bundled = brandKey ? BRAND_ICONS[brandKey] : undefined;
  const liveSrc = useLiveIconSrc(appId, Boolean(bundled));
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);

  if (bundled) {
    return (
      <img
        src={bundled.src}
        alt=""
        draggable={false}
        decoding="async"
        className={`object-contain select-none ${bundled.invertOnTile ? 'brand-img-mono' : ''} ${className}`}
      />
    );
  }
  if (liveSrc && failedSrc !== liveSrc) {
    const liveMeta = liveIconMetaFor(appId, name, containerName);
    return (
      <img
        src={liveSrc}
        alt=""
        draggable={false}
        decoding="async"
        onError={() => setFailedSrc(liveSrc)}
        className={`object-contain select-none rounded-[16%] ${liveMeta?.invertOnTile ? 'brand-img-mono' : ''} ${className}`}
      />
    );
  }
  const Icon = ICON_MAP[name] || Box;
  return <Icon className={className} aria-hidden="true" />;
};

export interface BrandMarkProps {
  name: string;
  appId?: string;
  containerName?: string;
  insightType?: string;
  className?: string;
  featured?: boolean;
}

/**
 * App Store–inspired icon squircle: renders bundled crisp vector artwork for known homelab apps
 * (so stopped/offline/demo apps never degrade to generic glyphs), live server-proxied icons for
 * custom installed apps, and tinted Lucide fallbacks otherwise.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  name,
  appId,
  containerName,
  insightType,
  className = 'h-11 w-11',
  featured,
}) => {
  const brandKey = brandKeyFor(appId, name, containerName, insightType);
  const bundled = brandKey ? BRAND_ICONS[brandKey] : undefined;
  const liveSrc = useLiveIconSrc(appId, Boolean(bundled));
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const liveMeta = !bundled ? liveIconMetaFor(appId, name, containerName) : undefined;
  const tint = bundled?.tint ?? liveMeta?.tint ?? getBrandTint(appId, name, containerName, insightType);
  const showLive = Boolean(!bundled && liveSrc && failedSrc !== liveSrc);
  const Icon = ICON_MAP[name] || Box;

  const surfaceClass = bundled?.surface === 'tinted' ? 'brand-tile-tinted' : 'brand-tile-glass';
  const tileClass = tint
    ? `brand-tile ${surfaceClass} shrink-0 ${featured ? 'brand-tile-featured' : ''} ${className}`
    : `brand-tile brand-tile-neutral shrink-0 ${featured ? 'brand-tile-featured' : ''} ${className}`;

  return (
    <span
      className={tileClass}
      style={tint ? ({ ['--brand-tint' as string]: tint } as React.CSSProperties) : undefined}
    >
      {bundled ? (
        <img
          src={bundled.src}
          alt=""
          draggable={false}
          decoding="async"
          className={`object-contain select-none ${bundled.scaleClass || 'h-[68%] w-[68%]'} ${
            bundled.invertOnTile
              ? 'brand-img-mono drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]'
              : 'drop-shadow-[0_2px_6px_rgba(0,0,0,0.28)]'
          }`}
        />
      ) : showLive ? (
        <img
          src={liveSrc!}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailedSrc(liveSrc)}
          className={`h-[70%] w-[70%] rounded-[20%] object-contain select-none ${
            liveMeta?.invertOnTile
              ? 'brand-img-mono drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]'
              : 'drop-shadow-[0_2px_6px_rgba(0,0,0,0.28)]'
          }`}
        />
      ) : (
        <Icon className="h-[46%] w-[46%] ink-1" aria-hidden="true" />
      )}
    </span>
  );
};

export const ACCENT_STYLES: Record<
  AccentTone,
  { badge: string; ring: string; stroke: string; glow: string; bar: string }
> = {
  sky: {
    badge: 'badge-sky',
    ring: 'text-[#8ab4e8]',
    stroke: '#6b9bd2',
    glow: 'rgba(107, 155, 210, 0.16)',
    bar: 'from-[#527fb3] to-[#74a3d8]',
  },
  peach: {
    badge: 'badge-peach',
    ring: 'text-[#dda171]',
    stroke: '#c88a55',
    glow: 'rgba(200, 138, 85, 0.16)',
    bar: 'from-[#a87143] to-[#cc8f5c]',
  },
  mint: {
    badge: 'badge-mint',
    ring: 'text-[#7ac4a5]',
    stroke: '#5da88a',
    glow: 'rgba(93, 168, 138, 0.16)',
    bar: 'from-[#478a6f] to-[#65b092]',
  },
  lavender: {
    badge: 'badge-lavender',
    ring: 'text-[#a1a6e3]',
    stroke: '#858cd4',
    glow: 'rgba(133, 140, 212, 0.16)',
    bar: 'from-[#6970b8] to-[#8c93db]',
  },
  rose: {
    badge: 'badge-rose',
    ring: 'text-[#d68ea3]',
    stroke: '#c2768e',
    glow: 'rgba(194, 118, 142, 0.16)',
    bar: 'from-[#9e5c72] to-[#c77d94]',
  },
  amber: {
    badge: 'badge-amber',
    ring: 'text-[#d8b56b]',
    stroke: '#c49e52',
    glow: 'rgba(196, 158, 82, 0.16)',
    bar: 'from-[#9e7d3c] to-[#c9a359]',
  },
};
