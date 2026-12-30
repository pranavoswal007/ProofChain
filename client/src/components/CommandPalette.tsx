import {
  AlertTriangle,
  BarChart3,
  ClipboardCheck,
  FilePlus2,
  LayoutDashboard,
  PackageCheck,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePurchaseOrders } from '@/api/hooks';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';

interface CommandItem {
  id: string;
  label: string;
  hint: string;
  to: string;
  icon: typeof LayoutDashboard;
  roles?: string[];
}

const COMMANDS: CommandItem[] = [
  {
    id: 'dash',
    label: 'Go to Dashboard',
    hint: 'Overview & KPIs',
    to: '/dashboard',
    icon: LayoutDashboard,
  },
  {
    id: 'analytics',
    label: 'Analytics & Scorecards',
    hint: 'KPIs, supplier scores, anomalies',
    to: '/analytics',
    icon: BarChart3,
    roles: ['Admin', 'Manager'],
  },
  {
    id: 'pos',
    label: 'Purchase Orders',
    hint: 'Filter & inspect orders',
    to: '/purchase-orders',
    icon: ClipboardCheck,
    roles: ['Admin', 'Manager', 'Warehouse'],
  },
  {
    id: 'new-po',
    label: 'Create Purchase Order',
    hint: 'Multi-line PO form',
    to: '/purchase-orders/new',
    icon: FilePlus2,
    roles: ['Admin', 'Manager'],
  },
  {
    id: 'receive',
    label: 'Receive Shipment Wizard',
    hint: 'Mobile-first receiving & evidence',
    to: '/receive',
    icon: PackageCheck,
    roles: ['Admin', 'Manager', 'Warehouse'],
  },
  {
    id: 'disputes',
    label: 'Disputes',
    hint: 'Review shortages & claims',
    to: '/disputes',
    icon: AlertTriangle,
    roles: ['Admin', 'Manager'],
  },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const { user } = useAuth();
  const trimmed = query.trim();
  const poSearchQuery = usePurchaseOrders({
    page: 1,
    limit: 5,
    search: trimmed.length > 0 && user?.role !== 'Supplier' ? trimmed : undefined,
  });

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMMANDS.filter((item) => {
      if (item.roles && user && !item.roles.includes(user.role)) return false;
      if (!q) return true;
      return item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q);
    });
  }, [query, user]);

  const matchingPOs =
    open && trimmed.length > 0 && user?.role !== 'Supplier'
      ? (poSearchQuery.data?.items ?? [])
      : [];

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/40 p-4 pt-20 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <Search className="h-4 w-4 text-slate-400" aria-hidden="true" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) {
                navigate(filtered[0].to);
                onClose();
              }
            }}
            placeholder="Jump to a page or action…"
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="max-h-72 overflow-y-auto p-2" role="listbox">
          {filtered.length === 0 && matchingPOs.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-slate-500">No matching commands</li>
          ) : (
            <>
              {filtered.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        navigate(item.to);
                        onClose();
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition-colors hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <span className="flex items-center gap-3 font-medium text-slate-800 dark:text-slate-100">
                        <Icon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                        {item.label}
                      </span>
                      <span className="text-xs text-slate-400">{item.hint}</span>
                    </button>
                  </li>
                );
              })}
              {matchingPOs.map((po) => (
                <li key={po._id}>
                  <button
                    type="button"
                    onClick={() => {
                      navigate(`/purchase-orders/${po._id}`);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition-colors hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-3 font-medium text-slate-800 dark:text-slate-100">
                      <ClipboardCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                      {po.poNumber}
                    </span>
                    <StatusBadge status={po.status} />
                  </button>
                </li>
              ))}
            </>
          )}
        </ul>
      </div>
    </div>
  );
}
