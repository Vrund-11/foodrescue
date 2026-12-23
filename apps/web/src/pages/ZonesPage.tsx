import {
  ROLE_ENUM,
  STORAGE_CONDITION_ENUM,
  type OrgRole,
  type StorageCondition,
} from '@foodrescue/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Copy,
  FileText,
  MapPinned,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { LeafletMap, type MapMarker } from '../components/LeafletMap.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import {
  CATEGORY_OPTIONS,
  formatDateTimeShort,
  formatListingStatus,
  formatRole,
  formatStorageCondition,
} from '../lib/format.js';

type ZonesTab = 'zones' | 'settings' | 'members' | 'audit';

export default function ZonesPage({ initialSection }: { initialSection?: ZonesTab } = {}) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const orgId = session?.activeOrganisationId ?? '';
  const [section, setSection] = useState<ZonesTab>(initialSection ?? 'zones');

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);

  const [zoneName, setZoneName] = useState('');
  const [centerLat, setCenterLat] = useState<number>(12.955);
  const [centerLng, setCenterLng] = useState<number>(77.62);
  const [radiusKm, setRadiusKm] = useState<number>(10);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteFullName, setInviteFullName] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('volunteer');
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null);

  const [publicDisplayName, setPublicDisplayName] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [baseLatitude, setBaseLatitude] = useState<number | null>(null);
  const [baseLongitude, setBaseLongitude] = useState<number | null>(null);
  const [acceptedCategories, setAcceptedCategories] = useState<string[]>([]);
  const [preferredCategories, setPreferredCategories] = useState<string[]>([]);
  const [supportedStorage, setSupportedStorage] = useState<StorageCondition[]>(['ambient', 'dry_packaged']);
  const [strictCapacity, setStrictCapacity] = useState(false);
  const [orgRadiusKm, setOrgRadiusKm] = useState<number>(12);
  const [maxConcurrentTasks, setMaxConcurrentTasks] = useState<number>(10);
  const [feedback, setFeedback] = useState<string | null>(null);

  const orgQuery = useQuery({
    queryKey: ['organisation', orgId],
    queryFn: () => api.getOrganisation(orgId),
    enabled: Boolean(orgId),
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => api.adminGetCategories(),
    enabled: Boolean(session),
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

  const orgAuditQuery = useQuery({
    queryKey: ['org-audit', orgId],
    queryFn: () => api.adminAudit(undefined),
    enabled: Boolean(orgId) && section === 'audit',
  });

  const orgExceptionsQuery = useQuery({
    queryKey: ['org-exceptions', orgId],
    queryFn: () => api.adminExceptions(),
    enabled: Boolean(orgId) && section === 'audit',
  });

  useEffect(() => {
    if (!orgQuery.data) return;
    setPublicDisplayName(orgQuery.data.publicDisplayName ?? orgQuery.data.name ?? '');
    setAddressLine(orgQuery.data.addressLine ?? '');
    setContactPhone(orgQuery.data.contactPhone ?? '');
    setContactEmail(orgQuery.data.contactEmail ?? '');
    setTimezone(orgQuery.data.timezone ?? 'Asia/Kolkata');
    setBaseLatitude(orgQuery.data.baseLatitude ?? null);
    setBaseLongitude(orgQuery.data.baseLongitude ?? null);
    setAcceptedCategories(orgQuery.data.acceptedCategories ?? []);
    setPreferredCategories(orgQuery.data.preferredCategories ?? []);
    setSupportedStorage(
      orgQuery.data.supportedStorage && orgQuery.data.supportedStorage.length > 0
        ? orgQuery.data.supportedStorage
        : ['ambient', 'dry_packaged'],
    );
    setStrictCapacity(Boolean(orgQuery.data.strictCapacity));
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

  const buildInviteUrl = (membershipId: string, token?: string) => {
    if (!token) return null;
    return `${window.location.origin}/accept-invite?membershipId=${encodeURIComponent(membershipId)}&token=${encodeURIComponent(token)}`;
  };

  const inviteMutation = useMutation({
    mutationFn: () =>
      api.inviteMember(orgId, {
        email: inviteEmail.trim(),
        fullName: inviteFullName.trim(),
        role: inviteRole,
      }),
    onSuccess: (member) => {
      setInviteEmail('');
      setInviteFullName('');
      const url = buildInviteUrl(member.membershipId, member.inviteToken);
      setLatestInviteUrl(url);
      setFeedback('Team member invited.');
      void queryClient.invalidateQueries({ queryKey: ['org-members', orgId] });
    },
  });

  const resendInviteMutation = useMutation({
    mutationFn: (membershipId: string) => api.resendMemberInvite(orgId, membershipId),
    onSuccess: (member) => {
      const url = buildInviteUrl(member.membershipId, member.inviteToken);
      setLatestInviteUrl(url);
      setFeedback(`Invitation refreshed for ${member.email}.`);
      void queryClient.invalidateQueries({ queryKey: ['org-members', orgId] });
    },
  });

  const updateMemberMutation = useMutation({
    mutationFn: ({
      membershipId,
      role,
      status,
    }: {
      membershipId: string;
      role?: string;
      status?: string;
    }) => api.updateMember(orgId, membershipId, { role, status }),
    onSuccess: () => {
      setFeedback('Member updated.');
      void queryClient.invalidateQueries({ queryKey: ['org-members', orgId] });
    },
  });

  const updateOrgMutation = useMutation({
    mutationFn: () =>
      api.updateOrganisation(orgId, {
        publicDisplayName: publicDisplayName.trim() || null,
        addressLine: addressLine.trim() || null,
        contactPhone: contactPhone.trim() || null,
        contactEmail: contactEmail.trim() || null,
        timezone: timezone.trim() || 'Asia/Kolkata',
        baseLatitude,
        baseLongitude,
        acceptedCategories,
        preferredCategories,
        supportedStorage,
        strictCapacity,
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
  const categoryOptions = (categoriesQuery.data?.data ?? []).filter((c) => c.isActive).map((c) => ({
    value: c.slug,
    label: c.label,
  }));
  const effectiveCategories =
    categoryOptions.length > 0 ? categoryOptions : [...CATEGORY_OPTIONS];

  const toggleItem = <T extends string>(list: T[], val: T, setter: (next: T[]) => void) => {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  };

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
    resendInviteMutation.error ??
    updateMemberMutation.error ??
    updateOrgMutation.error ??
    orgAuditQuery.error ??
    orgExceptionsQuery.error;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <MapPinned className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Organisation, Zones &amp; Members</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Configure service coordinates, matching capabilities, service corridors, team roles, and
            org audit trail.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Organisation tabs">
          {(
            [
              { id: 'zones', label: 'Zones & Overview', icon: MapPinned },
              { id: 'settings', label: 'Org Settings', icon: Settings },
              { id: 'members', label: `Members (${members.length})`, icon: Users },
              { id: 'audit', label: 'Audit & Exceptions', icon: FileText },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={section === t.id}
                onClick={() => setSection(t.id)}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${
                  section === t.id
                    ? 'bg-[#2563EB] text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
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

      {latestInviteUrl ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] p-3.5 text-xs text-[#1E40AF]">
          <div className="min-w-0 flex-1">
            <p className="font-bold">Dev Invite Link (also dispatched via SMTP outbox):</p>
            <p className="mt-0.5 truncate font-mono">{latestInviteUrl}</p>
          </div>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(latestInviteUrl)}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-[#2563EB] bg-white px-3 py-1 font-bold text-[#2563EB]"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy Link</span>
          </button>
        </div>
      ) : null}

      {activeError ? <ApiErrorBanner error={activeError} /> : null}

      {section === 'audit' ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Org Exceptions</h2>
            {(orgExceptionsQuery.data?.data ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">No expired or failed listings for this organisation.</p>
            ) : (
              <ul className="mt-4 space-y-2">
                {(orgExceptionsQuery.data?.data ?? []).map((item) => (
                  <li key={item.id} className="rounded-lg border border-slate-200 px-4 py-3 text-sm">
                    <Link to={`/listings/${item.id}`} className="font-bold text-slate-950 hover:text-[#2563EB]">
                      {item.title}
                    </Link>
                    <p className="text-xs text-slate-600">
                      {formatListingStatus(item.status)} · updated {formatDateTimeShort(item.expiresAt)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-bold text-slate-950">Org Impact &amp; Audit Events</h2>
            <ul className="mt-4 space-y-2">
              {(orgAuditQuery.data?.data ?? []).map((evt) => (
                <li key={evt.id} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#1E40AF]">{evt.eventType}</span>
                    <span className="text-slate-500">{formatDateTimeShort(evt.createdAt)}</span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-600">
                    {JSON.stringify(evt.payloadJson)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {section === 'zones' ? (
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
          ) : null}

          <div className={`space-y-6 ${section === 'zones' ? 'lg:col-span-5' : 'lg:col-span-12'}`}>
            {section === 'zones' || section === 'settings' ? (
              <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
                <h2 className="text-base font-bold text-slate-950">Organisation Profile &amp; Matching Capabilities</h2>
                <form
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    setFeedback(null);
                    updateOrgMutation.mutate();
                  }}
                  className="mt-4 space-y-4"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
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
                    <div>
                      <label htmlFor="org-timezone" className="block text-xs font-semibold text-slate-700">
                        Timezone
                      </label>
                      <input
                        id="org-timezone"
                        type="text"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="org-phone" className="block text-xs font-semibold text-slate-700">
                        Contact phone
                      </label>
                      <input
                        id="org-phone"
                        type="text"
                        value={contactPhone}
                        onChange={(e) => setContactPhone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="org-email" className="block text-xs font-semibold text-slate-700">
                        Contact email
                      </label>
                      <input
                        id="org-email"
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="org-address" className="block text-xs font-semibold text-slate-700">
                      Base address
                    </label>
                    <input
                      id="org-address"
                      type="text"
                      value={addressLine}
                      onChange={(e) => setAddressLine(e.target.value)}
                      placeholder="Street, neighborhood, city"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">Base coordinates (click map to set)</span>
                      <span className="font-mono-num text-slate-600">
                        {baseLatitude !== null && baseLongitude !== null
                          ? `${baseLatitude.toFixed(4)}, ${baseLongitude.toFixed(4)}`
                          : 'Not set (disqualified from matching)'}
                      </span>
                    </div>
                    <LeafletMap
                      center={[baseLatitude ?? 12.955, baseLongitude ?? 77.62]}
                      zoom={12}
                      markers={
                        baseLatitude !== null && baseLongitude !== null
                          ? [
                              {
                                id: 'org-base-coords',
                                lat: baseLatitude,
                                lng: baseLongitude,
                                label: publicDisplayName || 'Organisation base',
                                accent: 'primary',
                              },
                            ]
                          : []
                      }
                      onPickLocation={(lat, lng) => {
                        setBaseLatitude(lat);
                        setBaseLongitude(lng);
                      }}
                      className="h-44"
                      ariaLabel="Pick organisation base coordinates"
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

                  <div>
                    <p className="text-xs font-semibold text-slate-700">Accepted food categories</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {effectiveCategories.map((cat) => (
                        <button
                          key={cat.value}
                          type="button"
                          onClick={() =>
                            toggleItem(acceptedCategories, cat.value, setAcceptedCategories)
                          }
                          className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                            acceptedCategories.includes(cat.value)
                              ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1E40AF]'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-slate-700">Supported storage conditions</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {STORAGE_CONDITION_ENUM.map((sc) => (
                        <button
                          key={sc}
                          type="button"
                          onClick={() =>
                            toggleItem(supportedStorage, sc, (next) => {
                              if (next.length > 0) setSupportedStorage(next);
                            })
                          }
                          className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                            supportedStorage.includes(sc)
                              ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1E40AF]'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {formatStorageCondition(sc)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                    <input
                      type="checkbox"
                      checked={strictCapacity}
                      onChange={(e) => setStrictCapacity(e.target.checked)}
                      className="h-4 w-4 accent-[#2563EB]"
                    />
                    <span>Enforce strict recipient capacity check on reserve</span>
                  </label>

                  <button
                    type="submit"
                    disabled={updateOrgMutation.isPending}
                    className="min-h-[44px] w-full rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white hover:opacity-95"
                  >
                    {updateOrgMutation.isPending ? 'Saving...' : 'Save Settings'}
                  </button>
                </form>
              </section>
            ) : null}

            {section === 'zones' || section === 'members' ? (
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
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">{m.fullName}</p>
                        <p className="text-slate-500">
                          {m.email} · <span className="capitalize">{m.status}</span>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Role for ${m.fullName}`}
                          value={m.role}
                          onChange={(e) =>
                            updateMemberMutation.mutate({
                              membershipId: m.membershipId,
                              role: e.target.value,
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
                        >
                          {ROLE_ENUM.map((r) => (
                            <option key={r} value={r}>
                              {formatRole(r)}
                            </option>
                          ))}
                        </select>

                        {m.status === 'invited' ? (
                          <button
                            type="button"
                            onClick={() => resendInviteMutation.mutate(m.membershipId)}
                            className="inline-flex items-center gap-1 rounded border border-[#2563EB] px-2 py-1 text-[11px] font-semibold text-[#2563EB]"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            <span>Resend</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() =>
                            updateMemberMutation.mutate({
                              membershipId: m.membershipId,
                              status: m.status === 'suspended' ? 'active' : 'suspended',
                            })
                          }
                          className={`rounded border px-2 py-1 text-[11px] font-semibold ${
                            m.status === 'suspended'
                              ? 'border-emerald-300 text-emerald-700'
                              : 'border-red-200 text-red-700'
                          }`}
                        >
                          {m.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
