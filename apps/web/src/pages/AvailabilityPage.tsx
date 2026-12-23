import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { WEEKDAY_LABELS } from '../lib/format.js';
import type { AvailabilitySlotDto } from '../types/api.js';

function defaultWeekSlots(): AvailabilitySlotDto[] {
  return WEEKDAY_LABELS.map((_, weekday) => ({
    weekday,
    startTime: '09:00',
    endTime: '18:00',
    zoneId: null,
    isActive: weekday >= 1 && weekday <= 5,
  }));
}

function normalizeTimeInput(val: string): string {
  return val.slice(0, 5);
}

export default function AvailabilityPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [slots, setSlots] = useState<AvailabilitySlotDto[]>(defaultWeekSlots);
  const [savedNotice, setSavedNotice] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const isOrgAdmin =
    session?.activeRole === 'org_admin' || session?.activeRole === 'platform_admin';
  const [selectedVolunteerId, setSelectedVolunteerId] = useState<string>('');

  const membersQuery = useQuery({
    queryKey: ['org-members', session?.activeOrganisationId],
    queryFn: () => api.listMembers(session!.activeOrganisationId),
    enabled: Boolean(session && isOrgAdmin),
  });

  const volunteers = (membersQuery.data?.data ?? []).filter(
    (m) => m.role === 'volunteer' && m.status === 'active',
  );
  const targetVolunteerId = isOrgAdmin ? selectedVolunteerId || undefined : undefined;

  const availQuery = useQuery({
    queryKey: ['availability', session?.user.id, session?.activeOrganisationId, targetVolunteerId],
    queryFn: () => api.getAvailability(targetVolunteerId),
    enabled: Boolean(session),
  });

  const zonesQuery = useQuery({
    queryKey: ['zones', session?.activeOrganisationId],
    queryFn: () => api.listZones(session!.activeOrganisationId),
    enabled: Boolean(session?.activeOrganisationId),
  });

  useEffect(() => {
    const fetched = availQuery.data?.data;
    if (!fetched) return;
    if (fetched.length === 0) {
      setSlots(defaultWeekSlots());
      return;
    }
    const byDay = new Map<number, AvailabilitySlotDto>();
    for (const row of fetched) {
      byDay.set(row.weekday, {
        weekday: row.weekday,
        startTime: normalizeTimeInput(row.startTime),
        endTime: normalizeTimeInput(row.endTime),
        zoneId: row.zoneId ?? null,
        isActive: row.isActive,
      });
    }
    setSlots(
      WEEKDAY_LABELS.map(
        (_, weekday) =>
          byDay.get(weekday) ?? {
            weekday,
            startTime: '09:00',
            endTime: '18:00',
            zoneId: null,
            isActive: false,
          },
      ),
    );
  }, [availQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () =>
      api.replaceAvailability(
        slots.map((s) => ({
          weekday: s.weekday,
          startTime: normalizeTimeInput(s.startTime),
          endTime: normalizeTimeInput(s.endTime),
          zoneId: s.zoneId || null,
          isActive: s.isActive,
        })),
        targetVolunteerId,
      ),
    onSuccess: () => {
      setSavedNotice(true);
      void queryClient.invalidateQueries({ queryKey: ['availability'] });
      window.setTimeout(() => setSavedNotice(false), 3000);
    },
  });

  const handleSave = () => {
    setValidationError(null);
    for (const slot of slots) {
      if (!slot.isActive) continue;
      if (normalizeTimeInput(slot.endTime) <= normalizeTimeInput(slot.startTime)) {
        const day = WEEKDAY_LABELS[slot.weekday] ?? `Day ${slot.weekday}`;
        setValidationError(`${day}: End time must be strictly after start time.`);
        return;
      }
    }
    saveMutation.mutate();
  };

  const updateSlot = (weekday: number, patch: Partial<AvailabilitySlotDto>) => {
    setSavedNotice(false);
    setValidationError(null);
    setSlots((prev) => prev.map((s) => (s.weekday === weekday ? { ...s, ...patch } : s)));
  };

  const zones = zonesQuery.data?.data ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <CalendarClock className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Volunteer Availability</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Set active pickup windows and preferred service zones so coordinators see accurate
            matches.
          </p>
        </div>

        <button
          type="button"
          disabled={saveMutation.isPending || availQuery.isLoading}
          onClick={handleSave}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-lg bg-[#EA580C] px-5 py-2.5 text-sm font-bold text-black hover:opacity-90 disabled:opacity-60"
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          <span>{saveMutation.isPending ? 'Saving...' : 'Save Schedule'}</span>
        </button>
      </div>

      {isOrgAdmin ? (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <label htmlFor="avail-vol-filter" className="block text-xs font-semibold text-slate-700">
            Manage volunteer schedule
          </label>
          <select
            id="avail-vol-filter"
            value={selectedVolunteerId}
            onChange={(e) => setSelectedVolunteerId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">All / own organisation view</option>
            {volunteers.map((v) => (
              <option key={v.userId} value={v.userId}>
                {v.fullName} ({v.email})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {validationError ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3.5 text-sm font-semibold text-red-900">
          {validationError}
        </div>
      ) : null}

      {savedNotice ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-950"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
          <span>Weekly availability updated.</span>
        </div>
      ) : null}

      {availQuery.error || saveMutation.error ? (
        <ApiErrorBanner
          error={saveMutation.error ?? availQuery.error}
          onRetry={() => void availQuery.refetch()}
        />
      ) : null}

      {availQuery.isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {slots.map((slot) => {
            const label = WEEKDAY_LABELS[slot.weekday] ?? `Day ${slot.weekday}`;
            return (
              <section
                key={slot.weekday}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex min-h-[44px] items-center gap-3 text-sm font-bold text-slate-900">
                    <input
                      type="checkbox"
                      checked={slot.isActive}
                      onChange={(e) => updateSlot(slot.weekday, { isActive: e.target.checked })}
                      className="h-5 w-5 accent-[#2563EB]"
                    />
                    <span>{label}</span>
                  </label>

                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      slot.isActive
                        ? 'bg-[#EFF6FF] text-[#1E40AF]'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {slot.isActive ? 'Available' : 'Off'}
                  </span>
                </div>

                {slot.isActive ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <div>
                      <label
                        htmlFor={`avail-start-${slot.weekday}`}
                        className="block text-xs font-semibold text-slate-600"
                      >
                        Start time
                      </label>
                      <input
                        id={`avail-start-${slot.weekday}`}
                        type="time"
                        value={slot.startTime}
                        onChange={(e) => updateSlot(slot.weekday, { startTime: e.target.value })}
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`avail-end-${slot.weekday}`}
                        className="block text-xs font-semibold text-slate-600"
                      >
                        End time
                      </label>
                      <input
                        id={`avail-end-${slot.weekday}`}
                        type="time"
                        value={slot.endTime}
                        onChange={(e) => updateSlot(slot.weekday, { endTime: e.target.value })}
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`avail-zone-${slot.weekday}`}
                        className="block text-xs font-semibold text-slate-600"
                      >
                        Preferred zone
                      </label>
                      <select
                        id={`avail-zone-${slot.weekday}`}
                        value={slot.zoneId ?? ''}
                        onChange={(e) =>
                          updateSlot(slot.weekday, { zoneId: e.target.value || null })
                        }
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">Any active zone</option>
                        {zones.map((z) => (
                          <option key={z.id} value={z.id}>
                            {z.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
