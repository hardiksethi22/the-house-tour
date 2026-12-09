import React from 'react';
import type { BackdropTheme } from '../../../shared/types';

export type CanonicalBackdropTheme = 'graphite' | 'obsidian' | 'warm-charcoal';

const LEGACY_THEME_MAP: Record<BackdropTheme, CanonicalBackdropTheme> = {
  graphite: 'graphite',
  obsidian: 'obsidian',
  'warm-charcoal': 'warm-charcoal',
  'midnight-glass': 'graphite',
  'obsidian-slate': 'obsidian',
  'sakura-night': 'warm-charcoal',
};

export function normalizeBackdropTheme(theme?: BackdropTheme): CanonicalBackdropTheme {
  return (theme && LEGACY_THEME_MAP[theme]) || 'graphite';
}

const BACKDROP_STYLES: Record<
  CanonicalBackdropTheme,
  { base: string; primaryMist: string; secondaryMist: string }
> = {
  graphite: {
    base: '#08090c',
    primaryMist:
      'radial-gradient(65% 45% at 18% -5%, rgba(164, 194, 235, 0.085) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(55% 45% at 88% 100%, rgba(122, 168, 152, 0.055) 0%, transparent 74%)',
  },
  obsidian: {
    base: '#030305',
    primaryMist:
      'radial-gradient(70% 42% at 50% -10%, rgba(255, 255, 255, 0.055) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(50% 40% at 82% 95%, rgba(180, 192, 220, 0.035) 0%, transparent 74%)',
  },
  'warm-charcoal': {
    base: '#0c0b0a',
    primaryMist:
      'radial-gradient(65% 45% at 22% -5%, rgba(244, 214, 180, 0.075) 0%, transparent 72%)',
    secondaryMist:
      'radial-gradient(55% 45% at 85% 98%, rgba(212, 164, 132, 0.05) 0%, transparent 74%)',
  },
};

interface BackdropProps {
  theme: BackdropTheme;
}

export const CozyBackdrop: React.FC<BackdropProps> = ({ theme }) => {
  const palette = BACKDROP_STYLES[normalizeBackdropTheme(theme)];

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 select-none" aria-hidden="true">
      <div className="absolute inset-0 transition-colors duration-300" style={{ background: palette.base }} />
      <div className="absolute inset-0" style={{ background: palette.primaryMist }} />
      <div className="absolute inset-0" style={{ background: palette.secondaryMist }} />
      <div
        className="absolute inset-0 bg-black transition-opacity duration-200"
        style={{ opacity: 'var(--bg-dim)' }}
      />
    </div>
  );
};
