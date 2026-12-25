import React from 'react';
import { MoreHorizontal } from 'lucide-react';
import type { NavPage } from '../app/navigation';
import { WORKSPACE_NAV_ITEMS } from './LeftNavRail';
import type { DoctorAlertTone } from './WorkspaceTopbar';

/** Four primary destinations; everything else lives behind "More". */
const MOBILE_NAV_SLOTS: Array<{ id: NavPage; label: string }> = [
  { id: 'overview', label: 'Home' },
  { id: 'apps', label: 'Apps' },
  { id: 'servers', label: 'Nodes' },
  { id: 'tailmesh', label: 'Mesh' },
];

interface MobileBottomNavProps {
  page: NavPage;
  moreSheetOpen: boolean;
  isDrawerHostedActive: boolean;
  upgradesCount: number;
  auditCriticalCount: number;
  tabsCount: number;
  doctorAlertTone: DoctorAlertTone;
  onNavigate: (page: NavPage) => void;
  onOpenMore: () => void;
}

/** Mobile bottom navigation bar (four destinations plus the More sheet). */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  page,
  moreSheetOpen,
  isDrawerHostedActive,
  upgradesCount,
  auditCriticalCount,
  tabsCount,
  doctorAlertTone,
  onNavigate,
  onOpenMore,
}) => (
  <nav
    aria-label="Mobile quick navigation"
    className="glass-chrome fixed bottom-0 inset-x-0 z-40 flex lg:hidden items-center justify-around gap-1 border-t border-white/[0.1] px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom,0px))]"
  >
    {MOBILE_NAV_SLOTS.map((slot) => {
      const item = WORKSPACE_NAV_ITEMS.find((i) => i.id === slot.id);
      if (!item) return null;
      const Icon = item.icon;
      const active = page === slot.id && !moreSheetOpen;
      return (
        <button
          key={`mob-${slot.id}`}
          type="button"
          onClick={() => onNavigate(slot.id)}
          aria-current={active ? 'page' : undefined}
          className={`relative flex min-h-[46px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl py-1 px-1 text-[11px] leading-tight font-medium motion-safe:transition-transform duration-100 ease-[var(--ease-out)] motion-safe:active:scale-95 cursor-pointer ${
            active
              ? 'bg-white/[0.09] ink-1 shadow-xs'
              : 'ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:ink-1'
          }`}
        >
          <span className="relative">
            <Icon className="w-4 h-4 shrink-0" />
            {slot.id === 'servers' && upgradesCount > 0 && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-1.5 h-1.5 w-1.5 rounded-full bg-amber-400"
              />
            )}
          </span>
          <span className="truncate max-w-full">{slot.label}</span>
        </button>
      );
    })}

    <button
      type="button"
      onClick={onOpenMore}
      aria-expanded={moreSheetOpen}
      aria-haspopup="dialog"
      className={`relative flex min-h-[46px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl py-1 px-1 text-[11px] leading-tight font-medium motion-safe:transition-transform duration-100 ease-[var(--ease-out)] motion-safe:active:scale-95 cursor-pointer ${
        moreSheetOpen || isDrawerHostedActive
          ? 'bg-white/[0.09] ink-1 shadow-xs'
          : 'ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:ink-1'
      }`}
    >
      <span className="relative">
        <MoreHorizontal className="w-4 h-4 shrink-0" />
        {(auditCriticalCount > 0 || tabsCount > 0 || doctorAlertTone !== 'none') && (
          <span
            aria-hidden="true"
            className={`absolute -top-0.5 -right-1.5 h-1.5 w-1.5 rounded-full ${
              auditCriticalCount > 0 || doctorAlertTone === 'fail'
                ? 'bg-rose-400'
                : doctorAlertTone === 'warn'
                  ? 'bg-amber-400'
                  : 'bg-[#8dc7ff]'
            }`}
          />
        )}
      </span>
      <span className="truncate max-w-full">More</span>
    </button>
  </nav>
);
