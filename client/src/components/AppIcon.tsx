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
  /** Slightly brighter neutral plate when a mark has dark internal details (e.g. Radarr/Sonarr/Caddy). */
  surface?: 'glass' | 'tinted';
  scaleClass?: string;
}

/**
 * Official project marks (Homarr Labs dashboard-icons / Simple Icons) rendered as isolated
 * <img> URLs so SVG gradient IDs and .st* classes never collide across sibling icons.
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
  adguardhome: { src: adguardHomeSvg, tint: '#55be7e', surface: 'glass', scaleClass: 'h-[66%] w-[66%]' },
};

const SLUG_TO_BRAND: Record<string, string> = {
  'heart-pulse': 'uptime-kuma',
  'bar-chart-2': 'beszel',
  container: 'portainer',
  'arrow-up-circle': 'wud',
  'scroll-text': 'dozzle',
};

const APP_ID_TO_BRAND: Record<string, string> = {
  jellyfin: 'jellyfin',
  seerr: 'seerr',
  overseerr: 'seerr',
  radarr: 'radarr',
  sonarr: 'sonarr',
  prowlarr: 'prowlarr',
  qbittorrent: 'qbittorrent',
  immich: 'immich',
  nextcloud: 'nextcloud',
  syncthing: 'syncthing',
  'uptime-kuma': 'uptime-kuma',
  beszel: 'beszel',
  dozzle: 'dozzle',
  portainer: 'portainer',
  wud: 'wud',
  'whats-up-docker': 'wud',
  ntfy: 'ntfy',
  vaultwarden: 'vaultwarden',
  n8n: 'n8n',
  caddy: 'caddy',
  'caddy-oci': 'caddy',
  adguardhome: 'adguard',
  'adguard-home': 'adguard',
};

export interface AppIconProps {
  name: string;
  appId?: string;
  className?: string;
}

const brandKeyFor = (appId?: string, name?: string): string | undefined => {
  if (appId) {
    const key = appId.toLowerCase();
    if (APP_ID_TO_BRAND[key] && BRAND_ICONS[APP_ID_TO_BRAND[key]]) return APP_ID_TO_BRAND[key];
  }
  if (name) {
    const slug = name.toLowerCase();
    if (SLUG_TO_BRAND[slug] && BRAND_ICONS[SLUG_TO_BRAND[slug]]) return SLUG_TO_BRAND[slug];
    if (BRAND_ICONS[slug]) return slug;
  }
  return undefined;
};

export const hasBrandIcon = (appId?: string, name?: string): boolean => Boolean(brandKeyFor(appId, name));

export const getBrandTint = (appId?: string, name?: string): string | null => {
  const key = brandKeyFor(appId, name);
  return (key && BRAND_ICONS[key]?.tint) || null;
};

export const getBrandSvg = (appId?: string, name?: string): { src: string; tint: string } | null => {
  const key = brandKeyFor(appId, name);
  const entry = key ? BRAND_ICONS[key] : undefined;
  return entry ? { src: entry.src, tint: entry.tint } : null;
};

/**
 * Renders official brand logos as isolated <img> tags (CSP-safe, zero SVG id/class collisions)
 * and falls back to crisp Lucide glyphs for unknown/generic icons.
 */
export const AppIcon: React.FC<AppIconProps> = ({ name, appId, className = 'w-4 h-4' }) => {
  const brandKey = brandKeyFor(appId, name);
  const meta = brandKey ? BRAND_ICONS[brandKey] : undefined;
  if (meta) {
    return (
      <img
        src={meta.src}
        alt=""
        draggable={false}
        decoding="async"
        className={`object-contain select-none ${meta.invertOnTile ? 'brand-img-mono' : ''} ${className}`}
      />
    );
  }
  const Icon = ICON_MAP[name] || Box;
  return <Icon className={className} aria-hidden="true" />;
};

export interface BrandMarkProps {
  name: string;
  appId?: string;
  className?: string;
  featured?: boolean;
}

/**
 * App Store–inspired icon squircle: renders authentic multi-color brand artwork inside a
 * frosted glass tile with subtle brand ambient wash, crisp specular rim, and hover lift.
 */
const GENERIC_BRAND_TINTS: Record<string, string> = {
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

export const BrandMark: React.FC<BrandMarkProps> = ({ name, appId, className = 'h-11 w-11', featured }) => {
  const brandKey = brandKeyFor(appId, name);
  const meta = brandKey ? BRAND_ICONS[brandKey] : undefined;
  if (!meta) {
    const fallbackTint =
      (appId && GENERIC_BRAND_TINTS[appId.toLowerCase()]) ||
      GENERIC_BRAND_TINTS[name.toLowerCase()];
    if (fallbackTint) {
      return (
        <span
          className={`brand-tile brand-tile-glass shrink-0 ${featured ? 'brand-tile-featured' : ''} ${className}`}
          style={{ ['--brand-tint' as string]: fallbackTint }}
        >
          <AppIcon name={name} appId={appId} className="h-[46%] w-[46%] ink-1" />
        </span>
      );
    }
    return (
      <span className={`brand-tile brand-tile-neutral shrink-0 ${className}`}>
        <AppIcon name={name} appId={appId} className="h-[46%] w-[46%] ink-1" />
      </span>
    );
  }
  return (
    <span
      className={`brand-tile shrink-0 ${meta.surface === 'tinted' ? 'brand-tile-tinted' : 'brand-tile-glass'} ${
        featured ? 'brand-tile-featured' : ''
      } ${className}`}
      style={{ ['--brand-tint' as string]: meta.tint }}
    >
      <img
        src={meta.src}
        alt=""
        draggable={false}
        decoding="async"
        className={`object-contain select-none ${meta.scaleClass || 'h-[68%] w-[68%]'} ${
          meta.invertOnTile ? 'brightness-0 invert drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]' : 'drop-shadow-[0_2px_6px_rgba(0,0,0,0.28)]'
        }`}
      />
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
