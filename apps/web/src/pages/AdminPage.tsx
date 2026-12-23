import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  Download,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  ServerCrash,
  Shield,
  Users,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { api, API_BASE } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatDateTimeShort, formatListingStatus } from '../lib/format.js';
import type { AnyListing, CategoryConfigItem } from '../types/api.js';

type AdminTab = 'overview' | 'orgs' | 'users' | 'categories' | 'audit' | 'dlq';

export default function AdminPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<AdminTab>('overview');
  const [orgSearch, setOrgSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');

  const [pendingAction, setPendingAction] = useState<{
    kind: 'org' | 'user';
    id: string;
    label: string;
    nextStatus: 'active' | 'suspended';
  } | null>(null);
  const [actionReason, setActionReason] = useState('');

  const [categoriesDraft, setCategoriesDraft] = useState<CategoryConfigItem[]>([]);
  const [newCatSlug, setNewCatSlug] = useState('');
  const [newCatLabel, setNewCatLabel] = useState('');
  const [newCatBuffer, setNewCatBuffer] = useState(30);

  const [auditCursorStack, setAuditCursorStack] = useState<(string | undefined)[]>([undefined]);
  const currentAuditCursor = auditCursorStack[auditCursorStack.length - 1];

  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv');
  const [exportError, setExportError] = useState<string | null>(null);

  const [selectedException, setSelectedException] = useState<AnyListing | null>(null);

  const donationsQuery = useQuery({
    queryKey: ['dashboard', 'donations', 'admin'],
    queryFn: () => api.getDashboardDonations(),
    enabled: Boolean(session),
  });

  const exceptionsQuery = useQuery({
    queryKey: ['admin', 'exceptions'],
    queryFn: () => api.adminExceptions(),
    enabled: Boolean(session) && tab === 'overview',
  });

  const exceptionAuditQuery = useQuery({
    queryKey: ['admin', 'exception-audit', selectedException?.id],
    queryFn: () => api.adminAudit(undefined, selectedException!.id),
    enabled: Boolean(session && selectedException),
  });

  const orgsQuery = useQuery({
    queryKey: ['admin', 'organisations'],
    queryFn: () => api.adminListOrganisations(),
    enabled: Boolean(session) && tab === 'orgs',
  });

  const usersQuery = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: () => api.adminListUsers(),
    enabled: Boolean(session) && tab === 'users',
  });

  const categoriesQuery = useQuery({
    queryKey: ['admin', 'categories'],
    queryFn: () => api.adminGetCategories(),
    enabled: Boolean(session) && tab === 'categories',
  });

  const auditQuery = useQuery({
    queryKey: ['admin', 'audit', currentAuditCursor],
    queryFn: () => api.adminAudit(currentAuditCursor),
    enabled: Boolean(session) && tab === 'audit',
  });

  const dlqQuery = useQuery({
    queryKey: ['admin', 'dlq'],
    queryFn: () => api.adminListDlq(),
    enabled: Boolean(session) && tab === 'dlq',
  });

  useEffect(() => {
    if (categoriesQuery.data?.data) {
      setCategoriesDraft(categoriesQuery.data.data);
    }
  }, [categoriesQuery.data]);

  const orgStatusMutation = useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: 'active' | 'suspended'; reason: string }) =>
      api.adminUpdateOrgStatus(id, status, reason),
    onSuccess: () => {
      setPendingAction(null);
      setActionReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin', 'organisations'] });
    },
  });

  const userStatusMutation = useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: 'active' | 'suspended'; reason: string }) =>
      api.adminUpdateUserStatus(id, status, reason),
    onSuccess: () => {
      setPendingAction(null);
      setActionReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
    },
  });

  const saveCategoriesMutation = useMutation({
    mutationFn: () => api.adminPutCategories(categoriesDraft),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'categories'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });

  const createCategoryMutation = useMutation({
    mutationFn: () =>
      api.adminCreateCategory({
        slug: newCatSlug.trim().toLowerCase(),
        label: newCatLabel.trim(),
        minPickupBufferMinutes: newCatBuffer,
        isActive: true,
      }),
    onSuccess: () => {
      setNewCatSlug('');
      setNewCatLabel('');
      void queryClient.invalidateQueries({ queryKey: ['admin', 'categories'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });

  const deactivateCategoryMutation = useMutation({
    mutationFn: (slug: string) => api.adminDeactivateCategory(slug),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'categories'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });

  const replayDlqMutation = useMutation({
    mutationFn: (id: string) => api.adminReplayDlq(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'dlq'] });
    },
  });

  const handleExport = async () => {
    setExportError(null);
    try {
      const params = new URLSearchParams({ format: exportFormat });
      if (exportFrom) params.set('from', new Date(`${exportFrom}T00:00:00.000Z`).toISOString());
      if (exportTo) params.set('to', new Date(`${exportTo}T23:59:59.999Z`).toISOString());

      const res = await fetch(`${API_BASE}/admin/exports/impact?${params.toString()}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error(`Export returned HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `foodrescue-impact-anonymised-${new Date().toISOString().slice(0, 10)}.${exportFormat}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const orgs = (orgsQuery.data?.data ?? []).filter((o) =>
    `${o.name} ${o.publicDisplayName ?? ''}`.toLowerCase().includes(orgSearch.trim().toLowerCase()),
  );
  const users = (usersQuery.data?.data ?? []).filter((u) =>
    `${u.fullName} ${u.email}`.toLowerCase().includes(userSearch.trim().toLowerCase()),
  );

  const activeError =
    donationsQuery.error ??
    exceptionsQuery.error ??
    orgsQuery.error ??
    usersQuery.error ??
    categoriesQuery.error ??
    auditQuery.error ??
    dlqQuery.error ??
    orgStatusMutation.error ??
    userStatusMutation.error ??
    saveCategoriesMutation.error ??
    createCategoryMutation.error ??
    deactivateCategoryMutation.error ??
    replayDlqMutation.error;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <Shield className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Platform Administration</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Cross-org operations, moderation, category safety buffers, DLQ replay, audit trail,
            and anonymised impact export.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Export from date"
            value={exportFrom}
            onChange={(e) => setExportFrom(e.target.value)}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          />
          <input
            type="date"
            aria-label="Export to date"
            value={exportTo}
            onChange={(e) => setExportTo(e.target.value)}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          />
          <select
            aria-label="Export format"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'csv' | 'json')}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </select>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border-2 border-[#2563EB] bg-white px-4 py-2 text-xs font-bold text-[#2563EB] hover:bg-[#EFF6FF]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export Anonymised {exportFormat.toUpperCase()}</span>
          </button>
        </div>
      </div>

      <p className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2.5 text-xs text-slate-800">
        Export notice: Anonymised impact exports contain zero PII, zero exact coordinates,
        separate physical units, and nullable donor meal estimates.
      </p>

      {exportError ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900">
          {exportError}
        </div>
      ) : null}

      {activeError ? <ApiErrorBanner error={activeError} /> : null}

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="Admin sections">
        {(
          [
            { id: 'overview', label: 'Exceptions & Overview', icon: AlertTriangle },
            { id: 'orgs', label: 'Organisations', icon: Building2 },
            { id: 'users', label: 'Users', icon: Users },
            { id: 'categories', label: 'Categories', icon: Layers },
            { id: 'audit', label: 'Audit Trail', icon: FileText },
            { id: 'dlq', label: 'Dead Letter Queue', icon: ServerCrash },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
                tab === item.id
                  ? 'bg-[#2563EB] text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'overview' ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-semibold text-slate-600">Published Active</p>
              <p className="mt-1 font-mono-num text-2xl font-extrabold text-slate-950">
                {donationsQuery.data?.countsByStatus.published ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-semibold text-slate-600">Expiring &lt; 60m</p>
              <p className="mt-1 font-mono-num text-2xl font-extrabold text-[#EA580C]">
                {donationsQuery.data?.expiringSoonCount ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-semibold text-slate-600">Recent Failures</p>
              <p className="mt-1 font-mono-num text-2xl font-extrabold text-[#DC2626]">
                {donationsQuery.data?.recentFailureCount ?? 0}
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-bold text-slate-950">Expired &amp; Failed Donations</h2>
            {(exceptionsQuery.data?.data ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">No open exceptions.</p>
            ) : (
              <ul className="mt-4 space-y-2">
                {(exceptionsQuery.data?.data ?? []).map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3 text-sm"
                  >
                    <div>
                      <Link
                        to={`/listings/${item.id}`}
                        className="font-bold text-slate-950 hover:text-[#2563EB]"
                      >
                        {item.title}
                      </Link>
                      <p className="text-xs text-slate-600">
                        {item.donorDisplayName} · {formatListingStatus(item.status)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <ExpiryBadge expiresAt={item.expiresAt} compact />
                      <button
                        type="button"
                        onClick={() => setSelectedException(item)}
                        className="min-h-[36px] rounded-md border border-[#2563EB] px-2.5 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
                      >
                        Inspect Timeline
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {selectedException ? (
            <section className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/40 p-6">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-950">
                  Exception Timeline: {selectedException.title}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedException(null)}
                  className="text-xs font-semibold text-slate-600 hover:underline"
                >
                  Close drawer
                </button>
              </div>
              <ul className="mt-3 space-y-2">
                {(exceptionAuditQuery.data?.data ?? []).map((evt) => (
                  <li key={evt.id} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                    <div className="flex justify-between font-mono">
                      <span className="font-bold text-[#1E40AF]">{evt.eventType}</span>
                      <span className="text-slate-500">{formatDateTimeShort(evt.createdAt)}</span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-600">
                      {JSON.stringify(evt.payloadJson)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}

      {tab === 'orgs' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <input
            type="search"
            aria-label="Filter organisations"
            placeholder="Search organisations..."
            value={orgSearch}
            onChange={(e) => setOrgSearch(e.target.value)}
            className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />

          <ul className="space-y-2">
            {orgs.map((o) => (
              <li
                key={o.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-bold text-slate-950">{o.publicDisplayName ?? o.name}</p>
                  <p className="text-xs text-slate-600">
                    {o.type} · {o.serviceRadiusKm} km · status: {o.status}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setPendingAction({
                      kind: 'org',
                      id: o.id,
                      label: o.publicDisplayName ?? o.name,
                      nextStatus: o.status === 'active' ? 'suspended' : 'active',
                    })
                  }
                  className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                    o.status === 'active'
                      ? 'border border-red-300 text-red-700 hover:bg-red-50'
                      : 'bg-[#2563EB] text-white'
                  }`}
                >
                  {o.status === 'active' ? 'Suspend' : 'Activate'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === 'users' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <input
            type="search"
            aria-label="Filter users"
            placeholder="Search users by name or email..."
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />

          <ul className="space-y-2">
            {users.map((u) => (
              <li
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-bold text-slate-950">{u.fullName}</p>
                  <p className="text-xs text-slate-600">
                    {u.email} · status: {u.status}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setPendingAction({
                      kind: 'user',
                      id: u.id,
                      label: u.email,
                      nextStatus: u.status === 'active' ? 'suspended' : 'active',
                    })
                  }
                  className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                    u.status === 'active'
                      ? 'border border-red-300 text-red-700 hover:bg-red-50'
                      : 'bg-[#2563EB] text-white'
                  }`}
                >
                  {u.status === 'active' ? 'Suspend' : 'Activate'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === 'categories' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-950">Category Safety Buffers</h2>
            <button
              type="button"
              disabled={saveCategoriesMutation.isPending}
              onClick={() => saveCategoriesMutation.mutate()}
              className="min-h-[42px] rounded-lg bg-[#EA580C] px-4 py-2 text-xs font-bold text-black"
            >
              {saveCategoriesMutation.isPending ? 'Saving...' : 'Save Categories'}
            </button>
          </div>

          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              createCategoryMutation.mutate();
            }}
            className="grid gap-3 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/60 p-3 sm:grid-cols-4"
          >
            <input
              type="text"
              required
              minLength={2}
              aria-label="New category slug"
              placeholder="slug (e.g. snacks)"
              value={newCatSlug}
              onChange={(e) => setNewCatSlug(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
            />
            <input
              type="text"
              required
              minLength={2}
              aria-label="New category label"
              placeholder="Display label"
              value={newCatLabel}
              onChange={(e) => setNewCatLabel(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
            <input
              type="number"
              min={5}
              max={240}
              aria-label="New category buffer minutes"
              value={newCatBuffer}
              onChange={(e) => setNewCatBuffer(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm tabular-nums"
            />
            <button
              type="submit"
              disabled={createCategoryMutation.isPending}
              className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-bold text-white"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add Category</span>
            </button>
          </form>

          <div className="space-y-2">
            {categoriesDraft.map((cat, idx) => (
              <div
                key={cat.slug}
                className="grid items-center gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-5"
              >
                <span className="font-mono text-xs font-semibold text-slate-700">{cat.slug}</span>
                <input
                  type="text"
                  aria-label={`Label for ${cat.slug}`}
                  value={cat.label}
                  onChange={(e) =>
                    setCategoriesDraft((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row)),
                    )
                  }
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
                <input
                  type="number"
                  min={5}
                  max={240}
                  aria-label={`Min buffer minutes for ${cat.slug}`}
                  value={cat.minPickupBufferMinutes}
                  onChange={(e) =>
                    setCategoriesDraft((prev) =>
                      prev.map((row, i) =>
                        i === idx
                          ? { ...row, minPickupBufferMinutes: Number(e.target.value) }
                          : row,
                      ),
                    )
                  }
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
                />
                <label className="inline-flex items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={cat.isActive}
                    onChange={(e) =>
                      setCategoriesDraft((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, isActive: e.target.checked } : row,
                        ),
                      )
                    }
                    className="h-4 w-4 accent-[#2563EB]"
                  />
                  <span>Active</span>
                </label>
                {cat.isActive ? (
                  <button
                    type="button"
                    onClick={() => deactivateCategoryMutation.mutate(cat.slug)}
                    className="rounded border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                  >
                    Deactivate
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">Inactive</span>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === 'audit' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-950">
              Immutable Impact &amp; Audit Events (Page {auditCursorStack.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={auditCursorStack.length <= 1}
                onClick={() => setAuditCursorStack((prev) => prev.slice(0, -1))}
                className="min-h-[38px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!auditQuery.data?.hasMore || !auditQuery.data?.nextCursor}
                onClick={() => {
                  if (auditQuery.data?.nextCursor) {
                    setAuditCursorStack((prev) => [...prev, auditQuery.data!.nextCursor!]);
                  }
                }}
                className="min-h-[38px] rounded-lg border border-[#2563EB] px-3 py-1.5 text-xs font-bold text-[#2563EB] disabled:opacity-40"
              >
                Next page
              </button>
            </div>
          </div>
          <ul className="space-y-2">
            {(auditQuery.data?.data ?? []).map((evt) => (
              <li
                key={evt.id}
                className="rounded-lg border border-slate-200 px-4 py-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[#1E40AF]">{evt.eventType}</span>
                  <span className="text-slate-500 tabular-nums">
                    {formatDateTimeShort(evt.createdAt)}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-slate-600">
                  {JSON.stringify(evt.payloadJson)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === 'dlq' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-950">Worker Dead Letter Queue</h2>
            <button
              type="button"
              onClick={() => void dlqQuery.refetch()}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
          {(dlqQuery.data?.data ?? []).length === 0 ? (
            <p className="text-sm text-slate-600">No dead-letter jobs recorded.</p>
          ) : (
            <ul className="space-y-2">
              {(dlqQuery.data?.data ?? []).map((job) => (
                <li
                  key={job.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-4 text-xs"
                >
                  <div className="space-y-1">
                    <p className="font-mono font-bold text-slate-950">
                      {job.queueName} · {job.jobName}
                    </p>
                    <p className="text-red-700">{job.errorMessage}</p>
                    <p className="text-slate-500">
                      Failed {formatDateTimeShort(job.failedAt)} · Attempts: {job.attemptsMade}
                      {job.replayedAt ? ` · Replayed ${formatDateTimeShort(job.replayedAt)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={replayDlqMutation.isPending}
                    onClick={() => replayDlqMutation.mutate(job.id)}
                    className="min-h-[38px] rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-bold text-white"
                  >
                    Replay Job
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {pendingAction ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-action-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="admin-action-title" className="text-lg font-bold text-slate-950">
              {pendingAction.nextStatus === 'suspended' ? 'Suspend' : 'Activate'}{' '}
              {pendingAction.label}
            </h2>
            <textarea
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="Audit reason (required)"
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionReason.trim().length < 2}
                onClick={() => {
                  if (pendingAction.kind === 'org') {
                    orgStatusMutation.mutate({
                      id: pendingAction.id,
                      status: pendingAction.nextStatus,
                      reason: actionReason.trim(),
                    });
                  } else {
                    userStatusMutation.mutate({
                      id: pendingAction.id,
                      status: pendingAction.nextStatus,
                      reason: actionReason.trim(),
                    });
                  }
                }}
                className="min-h-[42px] rounded-lg bg-[#EA580C] px-4 py-2 text-xs font-bold text-black disabled:opacity-50"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
