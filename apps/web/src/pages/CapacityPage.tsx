import {
  STORAGE_CONDITION_ENUM,
  UNIT_ENUM,
  type FoodUnit,
  type StorageCondition,
} from '@foodrescue/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Plus, SlidersHorizontal } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatDateTimeShort, formatQuantity, formatStorageCondition } from '../lib/format.js';

export default function CapacityPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const orgId = session?.activeOrganisationId ?? '';
  const isOrgAdmin = session?.activeRole === 'org_admin';

  const [unit, setUnit] = useState<FoodUnit>('kg');
  const [zoneId, setZoneId] = useState<string>('');
  const [storageCondition, setStorageCondition] = useState<StorageCondition | ''>('hot_held');
  const [maxQuantity, setMaxQuantity] = useState<string>('100');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const capacityQuery = useQuery({
    queryKey: ['capacity', orgId],
    queryFn: () => api.listCapacity(orgId),
    enabled: Boolean(orgId),
  });

  const zonesQuery = useQuery({
    queryKey: ['zones', orgId],
    queryFn: () => api.listZones(orgId),
    enabled: Boolean(orgId),
  });

  const orgQuery = useQuery({
    queryKey: ['organisation', orgId],
    queryFn: () => api.getOrganisation(orgId),
    enabled: Boolean(orgId),
  });

  const upsertMutation = useMutation({
    mutationFn: () =>
      api.upsertCapacity(orgId, {
        zoneId: zoneId || null,
        unit,
        maxQuantity: Number(maxQuantity),
        storageCondition: storageCondition || null,
      }),
    onSuccess: () => {
      setSavedMsg('Capacity slot saved.');
      void queryClient.invalidateQueries({ queryKey: ['capacity', orgId] });
    },
  });

  const toggleStrictMutation = useMutation({
    mutationFn: (nextStrict: boolean) =>
      api.updateOrganisation(orgId, { strictCapacity: nextStrict }),
    onSuccess: () => {
      setSavedMsg('Strict capacity setting updated.');
      void queryClient.invalidateQueries({ queryKey: ['organisation', orgId] });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSavedMsg(null);
    upsertMutation.mutate();
  };

  const rows = capacityQuery.data?.data ?? [];
  const zones = zonesQuery.data?.data ?? [];
  const zoneById = new Map(zones.map((z) => [z.id, z.name]));
  const activeError = capacityQuery.error ?? upsertMutation.error ?? toggleStrictMutation.error;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <SlidersHorizontal className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Recipient Capacity &amp; Storage</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Capacities are tracked strictly per physical unit (kg, trays, packets) — never
            auto-converted.
          </p>
        </div>

        {orgQuery.data ? (
          <div className="flex items-center gap-3 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2.5 text-xs">
            <div>
              <span className="font-bold text-[#1E40AF]">Strict Capacity Enforcement: </span>
              <span className="font-semibold text-slate-900">
                {orgQuery.data.strictCapacity ? 'On' : 'Off'}
              </span>
            </div>
            {isOrgAdmin ? (
              <button
                type="button"
                disabled={toggleStrictMutation.isPending}
                onClick={() => toggleStrictMutation.mutate(!orgQuery.data!.strictCapacity)}
                className="min-h-[34px] rounded-lg border border-[#2563EB] bg-white px-3 py-1 font-semibold text-[#2563EB] hover:bg-slate-50"
              >
                {orgQuery.data.strictCapacity ? 'Disable' : 'Enable'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {savedMsg ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-950"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
          <span>{savedMsg}</span>
        </div>
      ) : null}

      {activeError ? (
        <ApiErrorBanner error={activeError} onRetry={() => void capacityQuery.refetch()} />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-5">
          <h2 className="text-base font-bold text-slate-950">Upsert Capacity Slot</h2>
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="cap-unit" className="block text-xs font-semibold text-slate-700">
                Canonical unit
              </label>
              <select
                id="cap-unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value as FoodUnit)}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {UNIT_ENUM.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cap-storage" className="block text-xs font-semibold text-slate-700">
                Storage condition (optional)
              </label>
              <select
                id="cap-storage"
                value={storageCondition}
                onChange={(e) => setStorageCondition(e.target.value as StorageCondition | '')}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Any storage condition</option>
                {STORAGE_CONDITION_ENUM.map((sc) => (
                  <option key={sc} value={sc}>
                    {formatStorageCondition(sc)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cap-zone" className="block text-xs font-semibold text-slate-700">
                Service zone (optional)
              </label>
              <select
                id="cap-zone"
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All organisation zones</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cap-max" className="block text-xs font-semibold text-slate-700">
                Maximum quantity ({unit})
              </label>
              <input
                id="cap-max"
                type="number"
                min={0}
                step="0.5"
                required
                value={maxQuantity}
                onChange={(e) => setMaxQuantity(e.target.value)}
                className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <button
              type="submit"
              disabled={upsertMutation.isPending}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-4 py-2.5 text-sm font-bold text-black hover:opacity-90 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{upsertMutation.isPending ? 'Saving...' : 'Save Capacity'}</span>
            </button>
          </form>
        </section>

        <section className="space-y-3 lg:col-span-7">
          <h2 className="text-base font-bold text-slate-950">Configured Capacities</h2>
          {capacityQuery.isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl bg-white" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
              No capacity slots configured yet. Add a capacity limit per unit to guide matching.
            </div>
          ) : (
            rows.map((row) => {
              const pct =
                row.maxQuantity > 0
                  ? Math.min(100, Math.round((row.reservedQuantity / row.maxQuantity) * 100))
                  : 0;
              return (
                <article
                  key={row.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="rounded bg-[#EFF6FF] px-2 py-0.5 text-xs font-bold uppercase text-[#1E40AF]">
                        {row.unit}
                      </span>
                      <span className="ml-2 text-sm font-semibold text-slate-900">
                        {row.zoneId ? (zoneById.get(row.zoneId) ?? 'Zone') : 'All zones'}
                      </span>
                      {row.storageCondition ? (
                        <span className="ml-2 text-xs text-slate-600">
                          · {formatStorageCondition(row.storageCondition)}
                        </span>
                      ) : null}
                    </div>
                    <span className="font-mono-num text-xs font-semibold text-slate-700">
                      {formatQuantity(row.reservedQuantity, row.unit)} /{' '}
                      {formatQuantity(row.maxQuantity, row.unit)}
                    </span>
                  </div>

                  <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full ${
                        pct >= 90 ? 'bg-[#DC2626]' : pct >= 70 ? 'bg-[#EA580C]' : 'bg-[#2563EB]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  <p className="mt-2 text-[11px] text-slate-500 tabular-nums">
                    Updated {formatDateTimeShort(row.updatedAt)} · {pct}% utilized
                  </p>
                </article>
              );
            })
          )}
        </section>
      </div>
    </div>
  );
}
