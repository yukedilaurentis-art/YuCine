import React from 'react';
import { Home, Layers, Search, Tv, User } from 'lucide-react';

export type AppTab = 'home' | 'search' | 'sources' | 'channels' | 'library' | 'profile';

interface BottomNavProps {
  activeTab: AppTab;
  onChange: (tab: AppTab) => void;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: 'Início', icon: Home },
  { id: 'search', label: 'Buscar', icon: Search },
  { id: 'sources', label: 'Fontes', icon: Layers },
  { id: 'channels', label: 'Canais', icon: Tv },
  { id: 'profile', label: 'Perfil', icon: User },
];

export const BottomNav: React.FC<BottomNavProps> = ({ activeTab, onChange }) => {
  return (
    <div className="yc-bottom-nav fixed inset-x-0 mb-nav-safe z-40 flex justify-center px-5 pointer-events-none">
      <nav
        aria-label="Navegação principal"
        className="yc-glass-nav pointer-events-auto flex w-full max-w-[332px] items-center justify-between gap-0.5 rounded-full p-1.5"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChange(id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex h-[48px] flex-1 flex-col items-center justify-center rounded-full transition-all duration-200 ${
                active
                  ? 'bg-white/16 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
                  : 'text-white/65 hover:text-white'
              }`}
            >
              <Icon className="h-[19px] w-[19px]" />
              <span className="mt-0.5 text-[10.5px] font-medium leading-none tracking-tight whitespace-nowrap">
                {label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
