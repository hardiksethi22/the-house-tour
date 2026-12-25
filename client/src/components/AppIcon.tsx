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

/** Subtle brand ambient tints for squircle rims and fallback Lucide glyphs. */
const APP_TINTS: Record<string, string> = {
  jellyfin: '#7b6cff',
  seerr: '#8b6cf6',
  overseerr: '#8b6cf6',
  radarr: '#e8b33c',
  sonarr: '#38bdf8',
  prowlarr: '#ea7a3d',
  qbittorrent: '#4e93ef',
  immich: '#ec6090',
  nextcloud: '#3784c9',
  syncthing: '#2cb3e6',
  'uptime-kuma': '#5cdd8b',
  beszel: '#747bff',
  dozzle: '#f5b025',
  portainer: '#3b82f6',
  wud: '#4aa8e0',
  'whats-up-docker': '#4aa8e0',
  ntfy: '#3ba58a',
  vaultwarden: '#3b6ef5',
  n8n: '#ea4b71',
  caddy: '#249ad2',
  'caddy-oci': '#249ad2',
  adguard: '#55be7e',
  adguardhome: '#55be7e',
  'adguard-home': '#55be7e',
  filedrop: '#ec8c52',
  termix: '#4f94ea',
  hermes: '#9b7ef2',
  'the-house-tour': '#42b89a',
  'heart-pulse': '#5cdd8b',
  'bar-chart-2': '#747bff',
  container: '#3b82f6',
  'arrow-up-circle': '#4aa8e0',
  'scroll-text': '#f5b025',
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
}

const EMPTY_APP_IDS: ReadonlySet<string> = new Set();

const LiveAppIconsContext = React.createContext<LiveAppIconsContextValue>({
  enabled: false,
  knownAppIds: EMPTY_APP_IDS,
});

export interface LiveAppIconsProviderProps {
  enabled: boolean;
  knownAppIds?: ReadonlySet<string>;
  children: React.ReactNode;
}

/** Enables live `/api/apps/:appId/icon` fetching for known apps outside demo mode. */
export const LiveAppIconsProvider: React.FC<LiveAppIconsProviderProps> = ({
  enabled,
  knownAppIds = EMPTY_APP_IDS,
  children,
}) => {
  const value = React.useMemo(() => ({ enabled, knownAppIds }), [enabled, knownAppIds]);
  return <LiveAppIconsContext.Provider value={value}>{children}</LiveAppIconsContext.Provider>;
};

const useLiveIconSrc = (appId?: string): string | null => {
  const { enabled, knownAppIds } = React.useContext(LiveAppIconsContext);
  if (!enabled || !appId || !knownAppIds.has(appId)) return null;
  return `/api/apps/${encodeURIComponent(appId)}/icon`;
};

export const getBrandTint = (appId?: string, name?: string): string | null => {
  if (appId) {
    const key = appId.toLowerCase();
    if (APP_TINTS[key]) return APP_TINTS[key];
  }
  if (name) {
    const slug = name.toLowerCase();
    if (APP_TINTS[slug]) return APP_TINTS[slug];
  }
  return null;
};

export interface AppIconProps {
  name: string;
  appId?: string;
  className?: string;
}

/**
 * Renders the app's live icon proxied from `/api/apps/:appId/icon` when available,
 * falling back to a crisp Lucide glyph in demo mode or when the icon is unavailable.
 */
export const AppIcon: React.FC<AppIconProps> = ({ name, appId, className = 'w-4 h-4' }) => {
  const liveSrc = useLiveIconSrc(appId);
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  if (liveSrc && failedSrc !== liveSrc) {
    return (
      <img
        src={liveSrc}
        alt=""
        draggable={false}
        decoding="async"
        onError={() => setFailedSrc(liveSrc)}
        className={`object-contain select-none ${className}`}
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
 * App Store–inspired icon squircle: renders the running app's own live icon inside a
 * frosted glass tile with subtle brand ambient wash, specular rim, and hover lift,
 * falling back gracefully to a tinted Lucide glyph.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ name, appId, className = 'h-11 w-11', featured }) => {
  const liveSrc = useLiveIconSrc(appId);
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const tint = getBrandTint(appId, name);
  const showLive = Boolean(liveSrc && failedSrc !== liveSrc);
  const Icon = ICON_MAP[name] || Box;

  const tileClass = tint
    ? `brand-tile brand-tile-glass shrink-0 ${featured ? 'brand-tile-featured' : ''} ${className}`
    : `brand-tile brand-tile-neutral shrink-0 ${featured ? 'brand-tile-featured' : ''} ${className}`;

  return (
    <span
      className={tileClass}
      style={tint ? ({ ['--brand-tint' as string]: tint } as React.CSSProperties) : undefined}
    >
      {showLive ? (
        <img
          src={liveSrc!}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailedSrc(liveSrc)}
          className="h-[70%] w-[70%] rounded-[18%] object-contain select-none drop-shadow-[0_2px_6px_rgba(0,0,0,0.28)]"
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
