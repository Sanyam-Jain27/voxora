import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  AudioWaveform,
  BookOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  PlusSquare,
  Swords,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { eloTier, initials } from '../lib/format';
import { cn } from '../lib/cn';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/match', label: 'Matchmaking', icon: Swords },
  { to: '/rooms/new', label: 'Create / Join', icon: PlusSquare },
  { to: '/notes', label: 'Revision Notes', icon: BookOpen },
  { to: '/profile', label: 'Progress & ELO', icon: TrendingUp },
  { to: '/ops', label: 'AI Pipeline Ops', icon: Activity },
];

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const tier = eloTier(user?.eloRating ?? 1200);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const sidebarContent = (
    <div className="flex h-full flex-col">
      {/* Brand */}
      <div className="flex items-center justify-between px-5 pt-6 pb-5">
        <NavLink to="/" className="flex items-center gap-2.5 group" onClick={() => setMobileOpen(false)}>
          <div className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-zinc-50">
            <AudioWaveform className="h-5 w-5" strokeWidth={2.2} />
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight text-zinc-50 leading-none">
              Voxora
            </div>
            <div className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
              Communication Arena
            </div>
          </div>
        </NavLink>
        <button
          type="button"
          className="lg:hidden rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3 py-2">
        <div className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
          Workspace
        </div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                cn(
                  'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150',
                  isActive
                    ? 'bg-white/[0.07] text-zinc-50 border border-white/[0.09]'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.03] border border-transparent'
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* Subtle workspace footer note */}
      <div className="mx-3 mb-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
        <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
          <span>Voxora Studio</span>
          <span className="inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
        </div>
        <p className="mt-1 text-[11px] leading-snug text-zinc-500">
          Live rooms, transcripts, notes & session review
        </p>
      </div>

      {/* User Card */}
      {user && (
        <div className="border-t border-white/[0.07] p-3">
          <div className="flex items-center gap-3 rounded-xl bg-white/[0.03] p-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/30 to-emerald-500/30 border border-white/10 text-xs font-bold text-zinc-100">
              {initials(user.displayName)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-zinc-100">{user.displayName}</div>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="font-mono font-semibold text-zinc-200 tabular-nums">
                  {user.eloRating} ELO
                </span>
                <span className={cn('font-medium', tier.color)}>· {tier.name}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-300 transition-colors cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:flex lg:w-64 lg:flex-col border-r border-white/[0.07] bg-[#161513]">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[82vw] border-r border-white/[0.08] bg-zinc-950">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Mobile top header */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.07] bg-zinc-950/80 px-4 py-3 backdrop-blur-xl lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/[0.06]"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-sm font-bold tracking-tight text-zinc-100">Voxora</span>
          <span className="font-mono text-xs text-emerald-300 tabular-nums">
            {user?.eloRating ?? 1200} ELO
          </span>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
