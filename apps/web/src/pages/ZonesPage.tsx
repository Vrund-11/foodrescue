import { ROLE_ENUM, type OrgRole } from '@foodrescue/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, MapPinned, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { LeafletMap, type MapMarker } from '../components/LeafletMap.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatRole } from '../lib/format.js';

export default function ZonesPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const orgId = session?.activeOrganisationId ?? '';

  const [zoneName, setZoneName] = useState('');
  const [centerLat, setCenterLat] = useState<number>(12.955);
  const [centerLng, setCenterLng] = useState<number>(77.62);
  const [radiusKm, setRadiusKm] = useState<number>(10);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteFullName, setInviteFullName] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('volunteer');

  const [publicDisplayName, setPublicDisplayName] = useState('');
  const [orgRadiusKm, setOrgRadiusKm] = useState<number>(12);
  const [maxConcurrentTasks, setMaxConcurrentTasks] = useState<number>(10);
  const [feedback, setFeedback] = useState<string | null>(null);

  const orgQuery = useQuery({
    queryKey: ['organisation', orgId],
    queryFn: () => api.getOrganisation(orgId),
    enabled: Boolean(orgId),
  });

  const zonesQuery = useQuery({
    queryKey: ['zones', orgId],
    queryFn: () => api.listZones(orgId),
    enabled: Boolean(orgId),
  });

  const membersQuery = useQuery({
    queryKey: ['org-members', orgId],
    queryFn: () => api.listMembers(orgId),
    enabled: Boolean(orgId),
  });

  useEffect(() => {
    if (!orgQuery.data) return;
    setPublicDisplayName(orgQuery.data.publicDisplayName ?? orgQuery.data.name ?? '');
    setOrgRadiusKm(orgQuery.data.serviceRadiusKm ?? 12);
    setMaxConcurrentTasks(orgQuery.data.maxConcurrentTasks ?? 10);
  }, [orgQuery.data]);

  const createZoneMutation = useMutation({
    mutationFn: () =>
      api.createZone(orgId, {
        name: zoneName.trim(),
        centerLatitude: centerLat,
        centerLongitude: centerLng,
        radiusKm,
        isActive: true,
      }),
    onSuccess: () => {
      setZoneName('');
      setFeedback('Service zone added.');
      void queryClient.invalidateQueries({ queryKey: ['zones', orgId] });
    },
  });

  const toggleZoneMutation = useMutation({
    mutationFn: ({ zoneId, isActive }: { zoneId: string; isActive: boolean }) =>
      api.updateZone(orgId, zoneId, { isActive }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['zones', orgId] });
    },
  });

  const deleteZoneMutation = useMutation({
    mutationFn: (zoneId: string) => api.deleteZone(orgId, zoneId),
    onSuccess: () => {
      setFeedback('Service zone removed.');
      void queryClient.invalidateQueries({ queryKey: ['zones', orgId] });
    },
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      api.inviteMember(orgId, {
        email: inviteEmail.trim(),
        fullName: inviteFullName.trim(),
        role: inviteRole,
      }),
    onSuccess: () => {
      setInviteEmail('');
      setInviteFullName('');
      setFeedback('Team member invited.');
      void queryClient.invalidateQueries({ queryKey: ['org-members', orgId] });
    },
  });

  const updateOrgMutation = useMutation({
    mutationFn: () =>
      api.updateOrganisation(orgId, {
        publicDisplayName: publicDisplayName.trim() || null,
        serviceRadiusKm: orgRadiusKm,
        maxConcurrentTasks,
      }),
    onSuccess: () => {
      setFeedback('Organisation settings updated.');
      void queryClient.invalidateQueries({ queryKey: ['organisation', orgId] });
    },
  });

  const zones = zonesQuery.data?.data ?? [];
  const members = membersQuery.data?.data ?? [];

  const markers: MapMarker[] = useMemo(() => {
    const list: MapMarker[] = zones.map((z) => ({
      id: z.id,
      lat: z.centerLatitude,
      lng: z.centerLongitude,
      label: `${z.name} (${z.radiusKm} km)`,
      accent: z.isActive ? 'primary' : 'urgent',
    }));
    list.push({
      id: 'new-zone-pin',
      lat: centerLat,
      lng: centerLng,
      label: zoneName.trim() || 'New zone center',
      accent: 'selected',
    });
    return list;
  }, [zones, centerLat, centerLng, zoneName]);

  const activeError =
    orgQuery.error ??
    zonesQuery.error ??
    membersQuery.error ??
    createZoneMutation.error ??
    toggleZoneMutation.error ??
    deleteZoneMutation.error ??
    inviteMutation.error ??
    updateOrgMutation.error;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
          <MapPinned className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
          <span>Organisation, Zones &amp; Members</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Configure service corridors on OpenStreetMap, default dispatch limits, and role-based
          team members.
        </p>
      </div>

      {feedback ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-950"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      ) : null}

      {activeError ? <ApiErrorBanner error={activeError} /> : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
          <h2 className="text-base font-bold text-slate-950">Service Zones</h2>
          <LeafletMap
            center={[centerLat, centerLng]}
            zoom={12}
            markers={markers}
            radiusKm={radiusKm}
            selectedId={selectedZoneId}
            onSelectMarker={(id) => setSelectedZoneId(id)}
            onPickLocation={(lat, lng) => {
              setCenterLat(lat);
              setCenterLng(lng);
            }}
            ariaLabel="Click map to place zone center pin"
          />

          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              setFeedback(null);
              createZoneMutation.mutate();
            }}
            className="grid gap-3 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/60 p-4 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              <label htmlFor="zone-name" className="block text-xs font-semibold text-slate-700">
                New zone name
              </label>
              <input
                id="zone-name"
                type="text"
                required
                minLength={2}
                value={zoneName}
                onChange={(e) => setZoneName(e.target.value)}
                placeholder="e.g., Indiranagar East Corridor"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="zone-radius" className="block text-xs font-semibold text-slate-700">
                Radius: <span className="font-mono-num">{radiusKm} km</span>
              </label>
              <input
                id="zone-radius"
                type="range"
                min={1}
                max={50}
                value={radiusKm}
                onChange={(e) => setRadiusKm(Number(e.target.value))}
                className="mt-2 w-full accent-[#2563EB]"
              />
            </div>

            <div className="flex items-end justify-end">
              <button
                type="submit"
                disabled={createZoneMutation.isPending}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#EA580C] px-4 py-2 text-xs font-bold text-black hover:opacity-90"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add Zone</span>
              </button>
            </div>
          </form>

          <ul className="space-y-2">
            {zones.map((z) => (
              <li
                key={z.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-semibold text-slate-900">{z.name}</p>
                  <p className="font-mono-num text-xs text-slate-500">
                    {z.centerLatitude.toFixed(4)}, {z.centerLongitude.toFixed(4)} · {z.radiusKm} km
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      toggleZoneMutation.mutate({ zoneId: z.id, isActive: !z.isActive })
                    }
                    className={`min-h-[36px] rounded-md border px-2.5 py-1 text-xs font-semibold ${
                      z.isActive
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : 'border-slate-300 bg-slate-50 text-slate-600'
                    }`}
                  >
                    {z.isActive ? 'Active' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete zone ${z.name}`}
                    onClick={() => deleteZoneMutation.mutate(z.id)}
                    className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-md border border-red-200 text-red-700 hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <div className="space-y-6 lg:col-span-5">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Organisation Profile</h2>
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                setFeedback(null);
                updateOrgMutation.mutate();
              }}
              className="mt-4 space-y-3"
            >
              <div>
                <label htmlFor="org-display" className="block text-xs font-semibold text-slate-700">
                  Public display name
                </label>
                <input
                  id="org-display"
                  type="text"
                  value={publicDisplayName}
                  onChange={(e) => setPublicDisplayName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="org-radius" className="block text-xs font-semibold text-slate-700">
                    Service radius (km)
                  </label>
                  <input
                    id="org-radius"
                    type="number"
                    min={1}
                    max={50}
                    value={orgRadiusKm}
                    onChange={(e) => setOrgRadiusKm(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="org-tasks" className="block text-xs font-semibold text-slate-700">
                    Max concurrent tasks
                  </label>
                  <input
                    id="org-tasks"
                    type="number"
                    min={1}
                    max={100}
                    value={maxConcurrentTasks}
                    onChange={(e) => setMaxConcurrentTasks(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={updateOrgMutation.isPending}
                className="min-h-[44px] w-full rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white hover:opacity-95"
              >
                {updateOrgMutation.isPending ? 'Saving...' : 'Save Settings'}
              </button>
            </form>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
              <Users className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
              <span>Team Members ({members.length})</span>
            </h2>

            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                setFeedback(null);
                inviteMutation.mutate();
              }}
              className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  minLength={2}
                  aria-label="Member full name"
                  placeholder="Full name"
                  value={inviteFullName}
                  onChange={(e) => setInviteFullName(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
                <input
                  type="email"
                  required
                  aria-label="Member email"
                  placeholder="email@example.org"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>

              <div className="flex gap-2">
                <select
                  aria-label="Member role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as OrgRole)}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  {ROLE_ENUM.map((r) => (
                    <option key={r} value={r}>
                      {formatRole(r)}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={inviteMutation.isPending}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg bg-[#EA580C] px-3.5 py-1.5 text-xs font-bold text-black"
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Invite</span>
                </button>
              </div>
            </form>

            <ul className="mt-4 space-y-2">
              {members.map((m) => (
                <li
                  key={m.membershipId}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-900">{m.fullName}</p>
                    <p className="text-slate-500">{m.email}</p>
                  </div>
                  <div className="text-right">
                    <span className="rounded bg-[#EFF6FF] px-2 py-0.5 font-semibold text-[#1E40AF]">
                      {formatRole(m.role)}
                    </span>
                    <p className="mt-0.5 text-[11px] capitalize text-slate-500">{m.status}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
