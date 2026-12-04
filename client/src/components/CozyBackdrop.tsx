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

const BACKDROP_STYLES: Record<CanonicalBackdropTheme, { base: string; sheen: string }> = {
  graphite: {
    base: '#09090b',
    sheen: 'radial-gradient(80% 45% at 50% -10%, rgba(255, 255, 255, 0.045) 0%, transparent 72%)',
  },
  obsidian: {
    base: '#040405',
    sheen: 'radial-gradient(80% 45% at 50% -10%, rgba(255, 255, 255, 0.03) 0%, transparent 70%)',
  },
  'warm-charcoal': {
    base: '#0d0c0b',
    sheen: 'radial-gradient(80% 45% at 50% -10%, rgba(255, 248, 238, 0.04) 0%, transparent 72%)',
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
      <div className="absolute inset-0" style={{ background: palette.sheen }} />
      <div
        className="absolute inset-0 bg-black transition-opacity duration-200"
        style={{ opacity: 'var(--bg-dim)' }}
      />
    </div>
  );
};
