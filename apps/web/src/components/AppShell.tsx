import type { MembershipRole } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  Building2,
  CalendarClock,
  ChevronDown,
  LayoutDashboard,
  LogOut,
  MapPinned,
  PackageCheck,
  PlusCircle,
  Shield,
  SlidersHorizontal,
  Truck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatRole } from '../lib/format.js';
import { useSse } from '../lib/sse.js';

interface NavItem {
  to: string;
  label: string;
  icon: typeof PackageCheck;
  roles?: MembershipRole[];
}

const NAV_ITEMS: NavItem[] = [
  { to: '/listings', label: 'Listings', icon: PackageCheck },
  {
    to: '/listings/new',
    label: 'Post Surplus',
    icon: PlusCircle,
    roles: ['donor', 'org_admin'],
  },
  {
    to: '/pickups',
    label: 'Pickups',
    icon: Truck,
    roles: ['volunteer', 'ngo_coordinator', 'community_kitchen', 'org_admin'],
  },
  {
    to: '/availability',
    label: 'Availability',
    icon: CalendarClock,
    roles: ['volunteer'],
  },
  {
    to: '/capacity',
    label: 'Capacity',
    icon: SlidersHorizontal,
    roles: ['ngo_coordinator', 'community_kitchen', 'org_admin'],
  },
  {
    to: '/zones',
    label: 'Org & Zones',
    icon: MapPinned,
    roles: ['org_admin', 'platform_admin'],
  },
  { to: '/impact', label: 'Impact', icon: Activity },
  {
    to: '/admin',
    label: 'Platform Admin',
    icon: Shield,
    roles: ['platform_admin'],
  },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { session, activeMembership, switchOrg, logout } = useAuth();
  const { status: sseStatus } = useSse();
  const navigate = useNavigate();

  const { data: unreadData } = useQuery({
    queryKey: ['notifications', 'unread-count', session?.activeOrganisationId],
    queryFn: () => api.listNotifications(true),
    enabled: Boolean(session),
    staleTime: 30_000,
  });

  const unreadCount = unreadData?.data.length ?? 0;

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (!item.roles) return true;
    if (!session) return false;
    return item.roles.includes(session.activeRole);
  });

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const isVolunteer = session?.activeRole === 'volunteer';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[#2563EB] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 border-b border-[#BFDBFE] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              to={session ? '/listings' : '/'}
              className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB] text-white">
                <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>FoodRescue</span>
            </Link>

            {session ? (
              <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
                {visibleNav.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/listings'}
                      className={({ isActive }) =>
                        cn(
                          'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150',
                          isActive
                            ? 'bg-[#EFF6FF] text-[#1E40AF]'
                            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                        )
                      }
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      <span>{item.label}</span>
                    </NavLink>
                  );
                })}
              </nav>
            ) : null}
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {session ? (
              <>
                <span
                  className={cn(
                    'hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium sm:inline-flex',
                    sseStatus === 'live'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-200 bg-amber-50 text-amber-800',
                  )}
                  title={sseStatus === 'live' ? 'Live updates connected' : 'Reconnecting live updates'}
                >
                  {sseStatus === 'live' ? (
                    <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{sseStatus === 'live' ? 'Live' : 'Reconnecting'}</span>
                </span>

                {session.memberships.length > 1 ? (
                  <div className="relative">
                    <label htmlFor="org-switcher" className="sr-only">
                      Switch active organisation
                    </label>
                    <div className="flex items-center">
                      <Building2
                        className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500"
                        aria-hidden="true"
                      />
                      <select
                        id="org-switcher"
                        value={activeMembership?.id ?? session.activeOrganisationId}
                        onChange={(e) => {
                          const target = session.memberships.find((m) => m.id === e.target.value);
                          if (target) {
                            void switchOrg(target.organisationId, {
                              membershipId: target.id,
                              role: target.role,
                            });
                          }
                        }}
                        className="min-h-[38px] max-w-[130px] truncate appearance-none rounded-lg border border-slate-300 bg-white pl-8 pr-7 text-xs font-semibold text-slate-800 hover:border-[#2563EB] sm:max-w-none"
                      >
                        {session.memberships.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.organisationName} ({formatRole(m.role)})
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-slate-500"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                ) : activeMembership ? (
                  <Link
                    to="/profile"
                    className="hidden rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-[#2563EB] md:inline-block"
                  >
                    {activeMembership.organisationName} · {formatRole(activeMembership.role)}
                  </Link>
                ) : null}

                <Link
                  to="/profile"
                  aria-label="Account profile"
                  className="hidden min-h-[40px] items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:inline-flex"
                >
                  Profile
                </Link>

                <Link
                  to="/notifications"
                  aria-label={`Notifications (${unreadCount} unread)`}
                  className="relative inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                >
                  <Bell className="h-4 w-4" aria-hidden="true" />
                  {unreadCount > 0 ? (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#EA580C] px-1 text-[10px] font-bold text-black tabular-nums">
                      {unreadCount}
                    </span>
                  ) : null}
                </Link>

                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  to="/login"
                  className="inline-flex min-h-[40px] items-center rounded-lg px-3 py-2 text-sm font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-[#EA580C] px-4 py-2 text-sm font-semibold text-black transition-opacity hover:opacity-90"
                >
                  Coordinate Food
                </Link>
              </div>
            )}
          </div>
        </div>

        {session ? (
          <nav
            aria-label="Mobile section navigation"
            className="flex items-center gap-1 overflow-x-auto border-t border-slate-100 px-4 py-2 lg:hidden"
          >
            {visibleNav.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/listings'}
                  className={({ isActive }) =>
                    cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold',
                      isActive ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600 hover:bg-slate-100',
                    )
                  }
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>
        ) : null}
      </header>

      <main
        id="main-content"
        className={cn(
          'mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8',
          isVolunteer ? 'pb-24 sm:pb-8' : 'pb-12',
        )}
      >
        {children}
      </main>

      {isVolunteer ? (
        <nav
          aria-label="Volunteer quick navigation"
          className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-[#BFDBFE] bg-white sm:hidden"
        >
          <Link
            to="/pickups"
            className="flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-800"
          >
            <Truck className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
            <span>Queue</span>
          </Link>
          <Link
            to="/availability"
            className="flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-800"
          >
            <CalendarClock className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
            <span>Availability</span>
          </Link>
          <Link
            to="/notifications"
            className="flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-800"
          >
            <Bell className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
            <span>Alerts</span>
          </Link>
          <Link
            to="/impact"
            className="flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-800"
          >
            <Activity className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
            <span>Impact</span>
          </Link>
        </nav>
      ) : null}
    </div>
  );
}
