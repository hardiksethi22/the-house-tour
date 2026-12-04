import React from 'react';
import { Bot, SlidersHorizontal, X } from 'lucide-react';
import type { BackdropTheme } from '../../../shared/types';
import { normalizeBackdropTheme, type CanonicalBackdropTheme } from './CozyBackdrop';

export interface AppearanceSettings {
  theme: BackdropTheme;
  backdropDim: number;
  flowSpeedSec: number;
  refreshIntervalSec: number;
  compactCards: boolean;
  showMascots: boolean;
}

interface SlidersPopoverProps {
  open: boolean;
  settings: AppearanceSettings;
  onChange: (next: AppearanceSettings) => void;
  onReset: () => void;
  onClose: () => void;
}

const THEMES: Array<{ id: CanonicalBackdropTheme; label: string; swatch: string }> = [
  { id: 'graphite', label: 'Graphite', swatch: 'from-zinc-600 via-zinc-800 to-zinc-950' },
  { id: 'obsidian', label: 'Obsidian', swatch: 'from-neutral-700 via-neutral-900 to-black' },
  { id: 'warm-charcoal', label: 'Warm Carbon', swatch: 'from-stone-600 via-stone-800 to-stone-950' },
];

function sliderFillStyle(value: number, min: number, max: number): React.CSSProperties {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return { '--slider-fill': `${pct.toFixed(1)}%` } as React.CSSProperties;
}

export const SlidersPopover: React.FC<SlidersPopoverProps> = ({
  open,
  settings,
  onChange,
  onReset,
  onClose,
}) => {
  if (!open) return null;

  const activeTheme = normalizeBackdropTheme(settings.theme);

  const update = <K extends keyof AppearanceSettings>(key: K, val: AppearanceSettings[K]) => {
    onChange({ ...settings, [key]: val });
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs p-3 sm:p-5" onClick={onClose}>
      <div
        className="liquid-glass animate-modal-in w-full max-w-sm self-start rounded-3xl p-5 shadow-2xl mt-14"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 ink-2" />
            <h3 className="text-sm font-semibold ink-1">Appearance & Telemetry</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1 ink-3 hover:ink-1 surface-chip cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mb-4">
          <p className="text-[11px] font-medium uppercase tracking-wider ink-3 mb-2">
            Surface Theme
          </p>
          <div className="grid grid-cols-3 gap-2">
            {THEMES.map((t) => {
              const active = activeTheme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => update('theme', t.id)}
                  className={`rounded-2xl p-2 text-left border transition cursor-pointer ${
                    active
                      ? 'surface-chip border-white/35 ring-1 ring-white/20 ink-1'
                      : 'surface-chip opacity-80 hover:opacity-100 ink-2'
                  }`}
                >
                  <div className={`h-3 w-full rounded-full bg-gradient-to-r ${t.swatch} mb-1.5 border border-white/10`} />
                  <span className="block truncate text-[11px] font-medium">{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 text-xs">
          <label className="block space-y-1.5">
            <div className="flex justify-between ink-2">
              <span>Canvas Dim</span>
              <span className="font-mono ink-1">{Math.round(settings.backdropDim * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={0.45}
              step={0.02}
              value={settings.backdropDim}
              style={sliderFillStyle(settings.backdropDim, 0, 0.45)}
              onChange={(e) => update('backdropDim', Number(e.target.value))}
              className="glass-slider w-full"
            />
          </label>

          <label className="block space-y-1.5">
            <div className="flex justify-between ink-2">
              <span>Flow Line Speed</span>
              <span className="font-mono ink-1">{settings.flowSpeedSec.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={0.8}
              max={4.5}
              step={0.1}
              value={settings.flowSpeedSec}
              style={sliderFillStyle(settings.flowSpeedSec, 0.8, 4.5)}
              onChange={(e) => update('flowSpeedSec', Number(e.target.value))}
              className="glass-slider w-full"
            />
          </label>

          <label className="block space-y-1.5">
            <div className="flex justify-between ink-2">
              <span>Live Metrics Refresh</span>
              <span className="font-mono ink-1">{settings.refreshIntervalSec}s</span>
            </div>
            <input
              type="range"
              min={4}
              max={30}
              step={1}
              value={settings.refreshIntervalSec}
              style={sliderFillStyle(settings.refreshIntervalSec, 4, 30)}
              onChange={(e) => update('refreshIntervalSec', Number(e.target.value))}
              className="glass-slider w-full"
            />
          </label>
        </div>

        <div className="mt-4 pt-3.5 border-t border-white/10 space-y-2.5 text-xs">
          <label className="flex items-center justify-between cursor-pointer">
            <span className="inline-flex items-center gap-1.5 ink-1">
              <Bot className="w-3.5 h-3.5 ink-2" />
              Node Mascots
            </span>
            <input
              type="checkbox"
              checked={settings.showMascots}
              onChange={(e) => update('showMascots', e.target.checked)}
              className="accent-zinc-200 h-4 w-4 rounded cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="ink-1">Compact Card Density</span>
            <input
              type="checkbox"
              checked={settings.compactCards}
              onChange={(e) => update('compactCards', e.target.checked)}
              className="accent-zinc-200 h-4 w-4 rounded cursor-pointer"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onReset}
          className="mt-4 w-full rounded-2xl surface-chip py-2 text-xs font-medium ink-1 transition cursor-pointer"
        >
          Reset to Defaults
        </button>
      </div>
    </div>
  );
};
