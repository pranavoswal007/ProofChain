import {
  AlertTriangle,
  BarChart3,
  Bell,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PackageCheck,
  Search,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { MotionConfig } from 'framer-motion';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import {
  queryKeys,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from '@/api/hooks';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { buildSocketConnectionConfig } from '@/lib/socketConfig';
import { cn, formatDateTimeOrgAndUtc } from '@/lib/utils';
import { CommandPalette } from './CommandPalette';

export function AppShell({ children }: { children: ReactNode }) {
  const { user, token, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const notificationsQuery = useNotifications(Boolean(token));
  const markReadMut = useMarkNotificationRead();
  const markAllReadMut = useMarkAllNotificationsRead();

  useEffect(() => {
    if (!token) return;
    const spec = buildSocketConnectionConfig(token, import.meta.env.VITE_SOCKET_URL);
    const socket = io(spec.url, spec.options);

    const refreshNotificationsAndLists = () => {
      void qc.invalidateQueries({ queryKey: queryKeys.notifications() });
      void qc.invalidateQueries({ queryKey: ['disputes'] });
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
    };

    socket.on('notification:new', refreshNotificationsAndLists);
    socket.on('dispute:created', refreshNotificationsAndLists);
    socket.on('dispute:updated', refreshNotificationsAndLists);
    socket.on('integrity:alert', refreshNotificationsAndLists);

    return () => {
      socket.disconnect();
    };
  }, [token, qc]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const navItems = [
    {
      to: '/dashboard',
      label: 'Dashboard',
      icon: LayoutDashboard,
      roles: ['Admin', 'Manager', 'Warehouse', 'Supplier'],
    },
    {
      to: '/analytics',
      label: 'Analytics',
      icon: BarChart3,
      roles: ['Admin', 'Manager'],
    },
    {
      to: '/purchase-orders',
      label: 'Purchase Orders',
      icon: ClipboardList,
      roles: ['Admin', 'Manager', 'Warehouse'],
    },
    {
      to: '/receive',
      label: 'Receive Shipment',
      icon: PackageCheck,
      roles: ['Admin', 'Manager', 'Warehouse'],
    },
    {
      to: '/disputes',
      label: 'Disputes',
      icon: AlertTriangle,
      roles: ['Admin', 'Manager'],
    },
  ].filter((item) => !user || item.roles.includes(user.role));

  const renderLinks = (onNavigate?: () => void) => (
    <nav className="space-y-1" aria-label="Main navigation">
      {navItems.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/dashboard' || item.to === '/analytics'}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex min-h-[44px] items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors duration-150',
                isActive
                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100',
              )
            }
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {item.label}
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
        {/* Desktop Sidebar */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 lg:flex">
          <Link to="/" className="mb-8 flex items-center gap-2.5 px-2 pt-1">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <span className="block text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                ProofChain
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                Delivery Ledger
              </span>
            </div>
          </Link>

          <div className="flex-1">{renderLinks()}</div>

          <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="mb-3 px-2">
              <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                {user?.name}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {user?.role} · {user?.email}
              </p>
            </div>
            <button
              type="button"
              onClick={async () => {
                const ok = await logout();
                if (ok) navigate('/login');
              }}
              className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </aside>

        {/* Main Column */}
        <div className="lg:pl-64">
          <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/85">
            <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  aria-label="Open navigation menu"
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 lg:hidden"
                >
                  <Menu className="h-5 w-5" />
                </button>
                <Link to="/" className="flex items-center gap-2 lg:hidden">
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                    ProofChain
                  </span>
                </Link>

                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  className="hidden min-h-[40px] items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-500 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400 dark:hover:bg-slate-800 sm:flex"
                >
                  <Search className="h-4 w-4" aria-hidden="true" />
                  <span>Quick jump…</span>
                  <kbd className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                    ⌘K
                  </kbd>
                </button>
              </div>

              <div className="relative flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  aria-label="Search commands"
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 sm:hidden"
                >
                  <Search className="h-5 w-5" />
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setNotifOpen((prev) => !prev)}
                    aria-label={
                      (notificationsQuery.data?.unreadCount ?? 0) > 0
                        ? `Open notifications (${notificationsQuery.data?.unreadCount} unread)`
                        : 'Open notifications'
                    }
                    aria-expanded={notifOpen}
                    className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Bell className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {(notificationsQuery.data?.unreadCount ?? 0) > 0 && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white tabular-nums"
                    >
                      {notificationsQuery.data?.unreadCount}
                    </span>
                  )}
                  {notifOpen && (
                    <div
                      role="region"
                      aria-label="Notifications feed"
                      className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="mb-2 flex items-center justify-between border-b border-slate-200 pb-2 dark:border-slate-800">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Notifications
                        </span>
                        {(notificationsQuery.data?.unreadCount ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => void markAllReadMut.mutateAsync()}
                            className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-72 space-y-1.5 overflow-y-auto">
                        {(notificationsQuery.data?.items ?? []).length === 0 ? (
                          <p className="py-6 text-center text-xs text-slate-600 dark:text-slate-300">
                            You are all caught up.
                          </p>
                        ) : (
                          (notificationsQuery.data?.items ?? []).map((n) => (
                            <div
                              key={n._id}
                              className={cn(
                                'rounded-xl border px-3 py-2 text-xs transition-colors',
                                n.read
                                  ? 'border-slate-200/70 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                                  : 'border-indigo-200 bg-indigo-50/70 text-slate-900 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-slate-100',
                              )}
                            >
                              <div className="flex items-start justify-between gap-2">
                                {n.link ? (
                                  <Link
                                    to={n.link}
                                    onClick={() => {
                                      setNotifOpen(false);
                                      if (!n.read) void markReadMut.mutateAsync(n._id);
                                    }}
                                    className="font-medium hover:underline"
                                  >
                                    {n.title}
                                  </Link>
                                ) : (
                                  <span className="font-medium">{n.title}</span>
                                )}
                                {!n.read && (
                                  <button
                                    type="button"
                                    onClick={() => void markReadMut.mutateAsync(n._id)}
                                    className="shrink-0 text-[10px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
                                  >
                                    Mark read
                                  </button>
                                )}
                              </div>
                              <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                                {formatDateTimeOrgAndUtc(n.createdAt).local}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </header>

          <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-40 flex bg-slate-950/40 backdrop-blur-xs lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div
              className="flex w-72 flex-col bg-white p-4 dark:bg-slate-900"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-6 flex items-center justify-between">
                <span className="text-base font-semibold text-slate-900 dark:text-slate-50">
                  ProofChain
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="flex-1">{renderLinks(() => setMobileMenuOpen(false))}</div>
              <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                <p className="mb-2 truncate text-xs text-slate-500 dark:text-slate-400">
                  {user?.name} ({user?.role})
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await logout();
                    if (ok) navigate('/login');
                  }}
                  className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-sm text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <LogOut className="h-4 w-4" />
                  Sign out
                </button>
              </div>
            </div>
          </div>
        )}

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </div>
    </MotionConfig>
  );
}
