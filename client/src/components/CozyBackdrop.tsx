import React from 'react';
import type { BackdropTheme } from '../../../shared/types';

export type CanonicalBackdropTheme = 'graphite' | 'obsidian' | 'warm-charcoal' | 'white';

const LEGACY_THEME_MAP: Record<BackdropTheme, CanonicalBackdropTheme> = {
  graphite: 'graphite',
  obsidian: 'obsidian',
  'warm-charcoal': 'warm-charcoal',
  white: 'white',
  'midnight-glass': 'graphite',
  'obsidian-slate': 'obsidian',
  'sakura-night': 'warm-charcoal',
};

export function normalizeBackdropTheme(theme?: BackdropTheme): CanonicalBackdropTheme {
  return (theme && LEGACY_THEME_MAP[theme]) || 'graphite';
}

const BACKDROP_STYLES: Record<
  CanonicalBackdropTheme,
  { base: string; primaryMist: string; secondaryMist: string; aurora: string[]; grid: string }
> = {
  graphite: {
    base: '#08090c',
    primaryMist:
      'radial-gradient(65% 45% at 18% -5%, rgba(164, 194, 235, 0.085) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(55% 45% at 88% 100%, rgba(122, 168, 152, 0.055) 0%, transparent 74%)',
    aurora: [
      'radial-gradient(closest-side at 50% 50%, rgba(92, 142, 232, 0.20) 0%, rgba(92, 142, 232, 0.13) 26%, rgba(92, 142, 232, 0.05) 54%, rgba(92, 142, 232, 0.012) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(130, 108, 220, 0.16) 0%, rgba(130, 108, 220, 0.10) 26%, rgba(130, 108, 220, 0.04) 54%, rgba(130, 108, 220, 0.01) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(72, 178, 156, 0.14) 0%, rgba(72, 178, 156, 0.09) 26%, rgba(72, 178, 156, 0.035) 54%, rgba(72, 178, 156, 0.008) 78%, transparent 100%)',
    ],
    grid: 'rgba(180, 200, 235, 0.05)',
  },
  obsidian: {
    base: '#030305',
    primaryMist:
      'radial-gradient(70% 42% at 50% -10%, rgba(255, 255, 255, 0.055) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(50% 40% at 82% 95%, rgba(180, 192, 220, 0.035) 0%, transparent 74%)',
    aurora: [
      'radial-gradient(closest-side at 50% 50%, rgba(160, 176, 255, 0.16) 0%, rgba(160, 176, 255, 0.10) 26%, rgba(160, 176, 255, 0.04) 54%, rgba(160, 176, 255, 0.01) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(230, 152, 200, 0.11) 0%, rgba(230, 152, 200, 0.07) 26%, rgba(230, 152, 200, 0.028) 54%, rgba(230, 152, 200, 0.007) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(120, 190, 235, 0.11) 0%, rgba(120, 190, 235, 0.07) 26%, rgba(120, 190, 235, 0.028) 54%, rgba(120, 190, 235, 0.007) 78%, transparent 100%)',
    ],
    grid: 'rgba(210, 220, 245, 0.045)',
  },
  'warm-charcoal': {
    base: '#0c0b0a',
    primaryMist:
      'radial-gradient(65% 45% at 22% -5%, rgba(244, 214, 180, 0.075) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(55% 45% at 85% 98%, rgba(212, 164, 132, 0.05) 0%, transparent 74%)',
    aurora: [
      'radial-gradient(closest-side at 50% 50%, rgba(238, 176, 118, 0.16) 0%, rgba(238, 176, 118, 0.10) 26%, rgba(238, 176, 118, 0.04) 54%, rgba(238, 176, 118, 0.01) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(222, 130, 150, 0.11) 0%, rgba(222, 130, 150, 0.07) 26%, rgba(222, 130, 150, 0.028) 54%, rgba(222, 130, 150, 0.007) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(196, 170, 104, 0.11) 0%, rgba(196, 170, 104, 0.07) 26%, rgba(196, 170, 104, 0.028) 54%, rgba(196, 170, 104, 0.007) 78%, transparent 100%)',
    ],
    grid: 'rgba(244, 220, 196, 0.05)',
  },
  white: {
    base: 'linear-gradient(155deg, #f8fafd 0%, #eef2f8 52%, #f4f6fb 100%)',
    primaryMist:
      'radial-gradient(68% 52% at 14% -8%, rgba(96, 165, 250, 0.16) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(58% 48% at 88% 100%, rgba(52, 211, 153, 0.12) 0%, transparent 74%)',
    aurora: [
      'radial-gradient(closest-side at 50% 50%, rgba(96, 165, 250, 0.20) 0%, rgba(96, 165, 250, 0.13) 26%, rgba(96, 165, 250, 0.05) 54%, rgba(96, 165, 250, 0.012) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(168, 130, 250, 0.16) 0%, rgba(168, 130, 250, 0.10) 26%, rgba(168, 130, 250, 0.04) 54%, rgba(168, 130, 250, 0.01) 78%, transparent 100%)',
      'radial-gradient(closest-side at 50% 50%, rgba(52, 211, 153, 0.14) 0%, rgba(52, 211, 153, 0.09) 26%, rgba(52, 211, 153, 0.035) 54%, rgba(52, 211, 153, 0.008) 78%, transparent 100%)',
    ],
    grid: 'rgba(15, 23, 42, 0.045)',
  },
};

interface BackdropProps {
  theme: BackdropTheme;
}

export const CozyBackdrop: React.FC<BackdropProps> = ({ theme }) => {
  const canonical = normalizeBackdropTheme(theme);
  const palette = BACKDROP_STYLES[canonical];

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 select-none overflow-hidden" aria-hidden="true">
      <div className="absolute inset-0 transition-[background-color,opacity] duration-300" style={{ background: palette.base }} />
      <div className="absolute inset-0" style={{ background: palette.primaryMist }} />
      <div className="absolute inset-0" style={{ background: palette.secondaryMist }} />
      {/* Slow-drifting ambient aurora rendered with multi-stop radial gradients (zero GPU blur passes). */}
      <div className="absolute -inset-[22%] opacity-75 cozy-aurora">
        <div
          className="absolute -left-[4%] -top-[6%] h-[76%] w-[68%] rounded-full cozy-aurora-a"
          style={{ background: palette.aurora[0] }}
        />
        <div
          className="absolute -right-[6%] top-[0%] h-[74%] w-[66%] rounded-full cozy-aurora-b"
          style={{ background: palette.aurora[1] }}
        />
        <div
          className="absolute left-[14%] -bottom-[8%] h-[72%] w-[72%] rounded-full cozy-aurora-c"
          style={{ background: palette.aurora[2] }}
        />
      </div>
      {/* Whisper-thin blueprint grid fading toward the edges; hints at infrastructure without noise. */}
      <div
        className="absolute inset-0 cozy-grid"
        style={{
          backgroundImage: `linear-gradient(${palette.grid} 1px, transparent 1px), linear-gradient(90deg, ${palette.grid} 1px, transparent 1px)`,
          backgroundSize: '56px 56px',
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(120% 90% at 50% 0%, transparent 30%, ${canonical === 'white' ? 'rgba(238,242,248,0.85)' : 'rgba(5,6,9,0.72)'} 100%)`,
        }}
      />
      <div
        className={`absolute inset-0 transition-opacity duration-200 ${
          canonical === 'white' ? 'bg-slate-900' : 'bg-black'
        }`}
        style={{ opacity: canonical === 'white' ? 'calc(var(--bg-dim) * 0.45)' : 'var(--bg-dim)' }}
      />
    </div>
  );
};
