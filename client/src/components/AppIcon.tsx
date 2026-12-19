import React from 'react';
import {
  Activity,
  ArrowUpCircle,
  Bell,
  Box,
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
  Shield,
  Smartphone,
  Sparkles,
  Terminal,
  Tv,
  UploadCloud,
  Workflow,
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
};

export const AppIcon: React.FC<{ name: string; className?: string }> = ({ name, className = 'w-4 h-4' }) => {
  const Icon = ICON_MAP[name] || Box;
  return <Icon className={className} />;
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
