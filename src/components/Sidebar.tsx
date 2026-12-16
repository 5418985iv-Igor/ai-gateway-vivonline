import {
  Cpu,
  FileCode2,
  FolderKanban,
  Network,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { NavSection } from '../types/gateway';

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  domain: string;
  serverIp: string;
  securityProgress: { done: number; total: number };
  isOpen: boolean;
  onClose: () => void;
  onResetDefaults: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof Network;
}> = [
  { id: 'overview', label: 'Архитектура и сервер', icon: Network },
  { id: 'providers', label: 'Провайдеры и модели', icon: Cpu },
  { id: 'projects', label: 'Проекты и алиасы', icon: FolderKanban },
  { id: 'files', label: 'Конфиги и экспорт', icon: FileCode2 },
  { id: 'security', label: 'Безопасность и запуск', icon: ShieldCheck },
];

export function Sidebar({
  activeSection,
  onSelect,
  domain,
  serverIp,
  securityProgress,
  isOpen,
  onClose,
  onResetDefaults,
}: SidebarProps) {
  const navContent = (
    <div className="flex h-full flex-col justify-between bg-white border-r border-[#E2E6EC]">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-[#E2E6EC] px-6">
          <span className="text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            AI Gateway
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden cursor-pointer"
            aria-label="Закрыть меню"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="p-3 space-y-1" aria-label="Основная навигация">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onClose();
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#1D4ED8]' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'security' && (
                  <span className="ml-2 font-mono text-xs tabular-nums text-slate-500">
                    {securityProgress.done}/{securityProgress.total}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-[#E2E6EC] p-4 space-y-3">
        <div className="space-y-1 text-xs text-slate-500">
          <div className="font-mono text-slate-700 truncate">{domain}</div>
          <div className="font-mono tabular-nums text-slate-500">VDS {serverIp}</div>
        </div>
        <button
          type="button"
          onClick={onResetDefaults}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#E2E6EC] bg-white px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Сбросить к стандарту
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-20 lg:block lg:w-64">
        {navContent}
      </aside>

      {isOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={onClose}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-72 max-w-[85vw]">{navContent}</aside>
        </div>
      )}
    </>
  );
}
