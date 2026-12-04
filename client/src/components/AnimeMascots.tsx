import React from 'react';
import type { MascotKind } from '../../../shared/types';

interface MascotProps {
  kind: MascotKind;
  online?: boolean;
  className?: string;
}

export const AnimeMascot: React.FC<MascotProps> = ({ kind, online = true, className = 'w-12 h-12' }) => {
  if (kind === 'cloud-chan') {
    return (
      <svg viewBox="0 0 64 64" className={`${className} animate-float-slow`} fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="cloudGrad" x1="8" y1="14" x2="56" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#e0f2fe" />
            <stop offset="100%" stopColor="#7dd3fc" />
          </linearGradient>
          <linearGradient id="haloGrad" x1="16" y1="8" x2="48" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fde68a" />
            <stop offset="100%" stopColor="#f9a8d4" />
          </linearGradient>
        </defs>
        {/* Subtle halo */}
        <ellipse cx="32" cy="13" rx="13" ry="3.2" stroke="url(#haloGrad)" strokeWidth="2.2" strokeOpacity="0.9" />
        {/* Cloud fox-spirit ears */}
        <path d="M18 27L21 17L28 24Z" fill="#bae6fd" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="1.2" />
        <path d="M46 27L43 17L36 24Z" fill="#bae6fd" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="1.2" />
        {/* Fluffy cloud body */}
        <path
          d="M16 47h32a10 10 0 0 0 2-19.8A13.5 13.5 0 0 0 23.5 23 11 11 0 0 0 16 47Z"
          fill="url(#cloudGrad)"
          stroke="#ffffff"
          strokeOpacity="0.85"
          strokeWidth="1.4"
        />
        {/* Cozy expression */}
        {online ? (
          <>
            <circle cx="26.5" cy="35" r="2.1" fill="#1e293b" />
            <circle cx="37.5" cy="35" r="2.1" fill="#1e293b" />
            <circle cx="27.2" cy="34.2" r="0.7" fill="#ffffff" />
            <circle cx="38.2" cy="34.2" r="0.7" fill="#ffffff" />
            <path d="M29.8 38.2q2.2 2 4.4 0" stroke="#1e293b" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : (
          <>
            <path d="M24 35h5M35 35h5" stroke="#475569" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M30 39h4" stroke="#475569" strokeWidth="1.5" strokeLinecap="round" />
          </>
        )}
        <ellipse cx="22.5" cy="37.5" rx="2.6" ry="1.4" fill="#f9a8d4" fillOpacity="0.6" />
        <ellipse cx="41.5" cy="37.5" rx="2.6" ry="1.4" fill="#f9a8d4" fillOpacity="0.6" />
      </svg>
    );
  }

  if (kind === 'home-kun') {
    return (
      <svg viewBox="0 0 64 64" className={`${className} animate-float-slow`} fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="homeGrad" x1="12" y1="16" x2="52" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffedd5" />
            <stop offset="100%" stopColor="#fdba74" />
          </linearGradient>
        </defs>
        {/* Studio cat ears */}
        <path d="M16 26L19 14L28 21Z" fill="#fed7aa" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="1.3" />
        <path d="M48 26L45 14L36 21Z" fill="#fed7aa" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="1.3" />
        <path d="M18.5 23L20.3 16.8L25.4 20.8Z" fill="#fb7185" fillOpacity="0.45" />
        <path d="M45.5 23L43.7 16.8L38.6 20.8Z" fill="#fb7185" fillOpacity="0.45" />
        {/* Cozy server chassis */}
        <rect x="13" y="20" width="38" height="30" rx="11" fill="url(#homeGrad)" stroke="#ffffff" strokeOpacity="0.88" strokeWidth="1.4" />
        {/* Glass screen face */}
        <rect x="18" y="25" width="28" height="17" rx="6" fill="#1e1b4b" fillOpacity="0.84" />
        {online ? (
          <>
            <path d="M23.5 33.5q2.2-2.6 4.4 0" stroke="#fde68a" strokeWidth="2" strokeLinecap="round" />
            <path d="M36.1 33.5q2.2-2.6 4.4 0" stroke="#fde68a" strokeWidth="2" strokeLinecap="round" />
            <path d="M30 36.8q2 1.8 4 0" stroke="#fda4af" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : (
          <path d="M25 34h14" stroke="#94a3b8" strokeWidth="1.8" strokeLinecap="round" />
        )}
        {/* Drive LEDs */}
        <circle cx="22" cy="46" r="1.5" fill="#4ade80" />
        <circle cx="27" cy="46" r="1.5" fill="#38bdf8" />
        <rect x="33" y="44.8" width="11" height="2.4" rx="1.2" fill="#ffffff" fillOpacity="0.55" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 64 64" className={`${className} animate-float-slow`} fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="botGrad" x1="16" y1="12" x2="48" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d1fae5" />
          <stop offset="100%" stopColor="#5eead4" />
        </linearGradient>
      </defs>
      {/* Antenna */}
      <line x1="32" y1="14" x2="32" y2="8" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
      <circle cx="32" cy="7" r="2.8" fill={online ? '#34d399' : '#94a3b8'} stroke="#ffffff" strokeWidth="1.2" />
      {/* Pocket handheld chassis */}
      <rect x="17" y="14" width="30" height="40" rx="9" fill="url(#botGrad)" stroke="#ffffff" strokeOpacity="0.88" strokeWidth="1.4" />
      {/* Screen */}
      <rect x="21" y="19" width="22" height="19" rx="5.5" fill="#0f172a" fillOpacity="0.86" />
      {online ? (
        <>
          <circle cx="27.5" cy="27.5" r="2" fill="#5eead4" />
          <circle cx="36.5" cy="27.5" r="2" fill="#5eead4" />
          <path d="M29.2 31.8q2.8 2.2 5.6 0" stroke="#a7f3d0" strokeWidth="1.6" strokeLinecap="round" />
        </>
      ) : (
        <path d="M26 28h12" stroke="#64748b" strokeWidth="1.8" strokeLinecap="round" />
      )}
      {/* Minimal D-pad & pill */}
      <circle cx="26.5" cy="45.5" r="2.3" fill="#ffffff" fillOpacity="0.65" />
      <rect x="33" y="44" width="8" height="3" rx="1.5" fill="#ffffff" fillOpacity="0.65" />
    </svg>
  );
};
