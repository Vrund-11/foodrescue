import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  MapPin,
  Phone,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Truck,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AllergenChips } from '../components/AllergenChips.js';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { LeafletMap } from '../components/LeafletMap.js';
import { QuantityDisplay } from '../components/QuantityDisplay.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { api, generateIdempotencyKey } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { computeExpiryStatus } from '../lib/expiry.js';
import {
  buildOsmDirectionsUrl,
  formatCategory,
  formatDateTimeShort,
  formatListingStatus,
  formatStorageCondition,
} from '../lib/format.js';
import type { MatchRecommendationDto } from '../types/api.js';

export default function ListingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const queryClient = useQueryClient();

  const [disclaimerAck, setDisclaimerAck] = useState(false);
  const [reserveNotes, setReserveNotes] = useState('');
  const [reserveSuccessMsg, setReserveSuccessMsg] = useState<string | null>(null);
  const [expandedMatchId, setExpandedMatchId] = useState<string | null>(null);

  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [volunteerIdInput, setVolunteerIdInput] = useState('');
  const [acceptDeadlineMin, setAcceptDeadlineMin] = useState(15);

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const [failModalOpen, setFailModalOpen] = useState(false);
  const [failReason, setFailReason] = useState('');

  const listingQuery = useQuery({
    queryKey: ['listing', id],
    queryFn: () => api.getListing(id!),
    enabled: Boolean(id && session),
  });

  const listing = listingQuery.data;
  const isOwnerOrg = Boolean(
    listing && session?.activeOrganisationId === listing.organisationId,
  );
  const isRecipientRole =
    session?.activeRole === 'ngo_coordinator' ||
    session?.activeRole === 'community_kitchen' ||
    session?.activeRole === 'org_admin';
  const canViewMatches = Boolean(
    session &&
      listing &&
      (session.activeRole === 'platform_admin' ||
        (isOwnerOrg && listing.status === 'published') ||
        (isRecipientRole &&
          !isOwnerOrg &&
          (listing.status === 'reserved' || listing.status === 'pickup_failed'))),
  );

  const matchesQuery = useQuery({
    queryKey: ['listing', id, 'matches'],
    queryFn: () => api.getListingMatches(id!),
    enabled: Boolean(id && canViewMatches),
  });

  const membersQuery = useQuery({
    queryKey: ['org-members', session?.activeOrganisationId],
    queryFn: () => api.listMembers(session!.activeOrganisationId),
    enabled: Boolean(
      session &&
        (session.activeRole === 'org_admin' ||
          session.activeRole === 'platform_admin' ||
          session.activeRole === 'ngo_coordinator' ||
          session.activeRole === 'community_kitchen'),
    ),
  });

  const reserveMutation = useMutation({
    mutationFn: () =>
      api.reserveListing(id!, reserveNotes.trim() || undefined, generateIdempotencyKey()),
    onSuccess: (res) => {
      setReserveSuccessMsg(
        `Reserved! Exact address unlocked: ${res.listing.exactAddress}. Assign a volunteer next.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
  });

  const assignMutation = useMutation({
    mutationFn: () =>
      api.assignPickupTask(
        id!,
        { volunteerId: volunteerIdInput.trim(), acceptDeadlineMinutes: acceptDeadlineMin },
        generateIdempotencyKey(),
      ),
    onSuccess: () => {
      setAssignModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
      void queryClient.invalidateQueries({ queryKey: ['pickup-tasks'] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: () => api.cancelReservation(id!, cancelReason.trim(), generateIdempotencyKey()),
    onSuccess: () => {
      setCancelModalOpen(false);
      setCancelReason('');
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
  });

  const closeMutation = useMutation({
    mutationFn: () => api.closeListing(id!, generateIdempotencyKey()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
  });

  const failMutation = useMutation({
    mutationFn: () => api.reportPickupFailed(id!, failReason.trim(), generateIdempotencyKey()),
    onSuccess: () => {
      setFailModalOpen(false);
      setFailReason('');
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
    },
  });

  const publishMutation = useMutation({
    mutationFn: () =>
      api.publishListing(id!, listingQuery.data?.version, generateIdempotencyKey()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listing', id] });
    },
  });

  const refreshMatchesMutation = useMutation({
    mutationFn: () => api.refreshListingMatches(id!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listing', id, 'matches'] });
    },
  });

  if (listingQuery.isLoading) {
    return <div className="h-96 animate-pulse rounded-xl border border-slate-200 bg-white" />;
  }

  if (listingQuery.error) {
    return (
      <div className="space-y-4">
        <Link to="/listings" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB]">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to listings</span>
        </Link>
        <ApiErrorBanner error={listingQuery.error} onRetry={() => void listingQuery.refetch()} />
      </div>
    );
  }

  if (!listing) return null;

  const expiry = computeExpiryStatus(listing.expiresAt);
  const hasExact = 'exactAddress' in listing && Boolean(listing.exactAddress);
  const matches = matchesQuery.data?.data ?? [];
  const volunteers = (membersQuery.data?.data ?? []).filter((m) => m.role === 'volunteer');
  const activeError =
    reserveMutation.error ??
    assignMutation.error ??
    cancelMutation.error ??
    closeMutation.error ??
    failMutation.error ??
    publishMutation.error;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/listings"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to listings</span>
        </Link>

        <span className="rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1 text-xs font-bold text-[#1E40AF]">
          Status: {formatListingStatus(listing.status)} (v{listing.version})
        </span>
      </div>

      <SafetyDisclaimerBanner />

      {reserveSuccessMsg ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm font-semibold text-emerald-950"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>{reserveSuccessMsg}</span>
        </div>
      ) : null}

      {activeError ? (
        <ApiErrorBanner
          error={activeError}
          onRetry={() => {
            void listingQuery.refetch();
          }}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <span className="text-xs font-semibold uppercase tracking-wide text-[#2563EB]">
                {formatCategory(listing.category)}
              </span>
              <h1 className="mt-1 text-2xl font-bold text-slate-950">{listing.title}</h1>
              <p className="mt-1 text-sm text-slate-600">{listing.donorDisplayName}</p>
            </div>
            <ExpiryBadge expiresAt={listing.expiresAt} />
          </div>

          <QuantityDisplay
            quantity={listing.quantity}
            unit={listing.unit}
            estimatedMeals={listing.estimatedMeals}
            layout="stacked"
          />

          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
              Allergens
            </p>
            <AllergenChips
              allergens={listing.allergens}
              allergensNoneConfirmed={listing.allergensNoneConfirmed}
            />
          </div>

          <dl className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs">
            <div>
              <dt className="font-semibold text-slate-500">Storage</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {formatStorageCondition(listing.storageCondition)}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-slate-500">Prepared</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">
                {formatDateTimeShort(listing.preparedAt)}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-slate-500">Pickup window</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">
                {formatDateTimeShort(listing.pickupStartAt)} – {formatDateTimeShort(listing.pickupEndAt)}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-slate-500">Expires at</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">
                {formatDateTimeShort(listing.expiresAt)}
              </dd>
            </div>
          </dl>

          <div className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/60 p-4">
            <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
              {hasExact ? (
                <MapPin className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
              ) : (
                <Lock className="h-4 w-4 text-slate-500" aria-hidden="true" />
              )}
              <span>Pickup Address &amp; Donor Contact</span>
            </h2>

            {hasExact ? (
              <div className="mt-2 space-y-1.5 text-sm text-slate-800">
                <p className="font-semibold">
                  {(listing as { exactAddress: string }).exactAddress}
                </p>
                {'pickupInstructions' in listing && listing.pickupInstructions ? (
                  <p className="text-xs text-slate-700">{listing.pickupInstructions}</p>
                ) : null}
                {'donorContact' in listing && listing.donorContact ? (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                    <span className="font-semibold">{listing.donorContact.organisationName}</span>
                    {listing.donorContact.phone ? (
                      <a
                        href={`tel:${listing.donorContact.phone}`}
                        className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline"
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{listing.donorContact.phone}</span>
                      </a>
                    ) : null}
                  </div>
                ) : null}
                <a
                  href={buildOsmDirectionsUrl(listing.latitude, listing.longitude)}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] hover:underline"
                >
                  Open directions in OpenStreetMap
                </a>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-slate-700">
                {listing.coarseAreaLabel ?? 'Approximate corridor'} — exact address and donor phone
                remain redacted until your organisation reserves this listing.
              </p>
            )}
          </div>

          <LeafletMap
            center={[listing.latitude, listing.longitude]}
            zoom={13}
            markers={[
              {
                id: listing.id,
                lat: listing.latitude,
                lng: listing.longitude,
                label: hasExact
                  ? (listing as { exactAddress: string }).exactAddress
                  : (listing.coarseAreaLabel ?? 'Approximate pickup zone'),
                accent: 'primary',
              },
            ]}
            className="h-56"
            ariaLabel="Listing pickup location on OpenStreetMap"
          />
        </section>

        <aside className="space-y-5 lg:col-span-5">
          {/* Action panel */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-950">Coordination Actions</h2>

            {isRecipientRole && !isOwnerOrg && listing.status === 'published' ? (
              <div className="space-y-3">
                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
                  <input
                    type="checkbox"
                    checked={disclaimerAck}
                    onChange={(e) => setDisclaimerAck(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#2563EB]"
                  />
                  <span>
                    I acknowledge FoodRescue does not assure food safety and our team will inspect
                    food upon collection.
                  </span>
                </label>

                <div>
                  <label htmlFor="reserve-notes" className="block text-xs font-semibold text-slate-700">
                    Dispatch note (optional)
                  </label>
                  <input
                    id="reserve-notes"
                    type="text"
                    maxLength={300}
                    value={reserveNotes}
                    onChange={(e) => setReserveNotes(e.target.value)}
                    placeholder="Insulated crates ready"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <button
                  type="button"
                  disabled={!disclaimerAck || expiry.isExpired || reserveMutation.isPending}
                  aria-disabled={expiry.isExpired}
                  onClick={() => reserveMutation.mutate()}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-5 py-3 text-sm font-bold text-black hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {expiry.isExpired
                      ? 'Expired — Cannot Reserve'
                      : reserveMutation.isPending
                        ? 'Reserving...'
                        : 'Reserve Listing'}
                  </span>
                </button>
              </div>
            ) : null}

            {isRecipientRole && !isOwnerOrg && (listing.status === 'reserved' || listing.status === 'pickup_failed') ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setAssignModalOpen(true)}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-bold text-white hover:opacity-95"
                >
                  <Truck className="h-4 w-4" aria-hidden="true" />
                  <span>Assign Volunteer</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(true)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  <XCircle className="h-4 w-4" aria-hidden="true" />
                  <span>Cancel Reservation</span>
                </button>
              </div>
            ) : null}

            {isOwnerOrg && listing.status === 'draft' ? (
              <button
                type="button"
                disabled={publishMutation.isPending}
                onClick={() => publishMutation.mutate()}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-4 py-2.5 text-sm font-bold text-black hover:opacity-90"
              >
                <span>{publishMutation.isPending ? 'Publishing...' : 'Publish Draft'}</span>
              </button>
            ) : null}

            {isOwnerOrg && listing.status === 'delivered' ? (
              <button
                type="button"
                disabled={closeMutation.isPending}
                onClick={() => closeMutation.mutate()}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-bold text-white hover:opacity-95"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>{closeMutation.isPending ? 'Confirming...' : 'Confirm Closure'}</span>
              </button>
            ) : null}

            {(isOwnerOrg || isRecipientRole) && listing.status === 'pickup_assigned' ? (
              <button
                type="button"
                onClick={() => setFailModalOpen(true)}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span>Report Pickup Failed</span>
              </button>
            ) : null}
          </div>

          {/* Advisory Match Recommendations */}
          <div className="rounded-xl border border-[#BFDBFE] bg-white p-6 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-base font-bold text-slate-950">
                  <Sparkles className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
                  <span>Match Recommendations</span>
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Advisory ranking only — coordinator confirms every assignment.
                </p>
              </div>
              <button
                type="button"
                onClick={() => refreshMatchesMutation.mutate()}
                disabled={refreshMatchesMutation.isPending}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh</span>
              </button>
            </div>

            {matches.length === 0 ? (
              <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                No computed advisory matches yet. Click Refresh to queue matching analysis.
              </p>
            ) : (
              <ul className="mt-4 space-y-3">
                {matches.map((match: MatchRecommendationDto) => {
                  const pct = Math.round(match.score * 100);
                  const isExpanded = expandedMatchId === match.id;
                  return (
                    <li
                      key={match.id}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-bold uppercase text-[#2563EB]">
                            #{match.rank} {match.targetType}
                          </span>
                          <p className="text-sm font-semibold text-slate-900">
                            {match.targetLabel ?? match.targetId.slice(0, 8)}
                          </p>
                        </div>
                        <span className="rounded-full bg-[#EFF6FF] px-2.5 py-1 font-mono-num text-xs font-bold text-[#1E40AF]">
                          Advisory {pct}%
                        </span>
                      </div>

                      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full bg-[#2563EB]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedMatchId(isExpanded ? null : match.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB]"
                        >
                          <span>{isExpanded ? 'Hide score breakdown' : 'View score breakdown'}</span>
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>

                        {isRecipientRole &&
                        !isOwnerOrg &&
                        match.targetType === 'volunteer' &&
                        (listing.status === 'reserved' || listing.status === 'pickup_failed') ? (
                          <button
                            type="button"
                            onClick={() => {
                              setVolunteerIdInput(match.targetId);
                              setAssignModalOpen(true);
                            }}
                            className="rounded-md border border-[#2563EB] bg-white px-2.5 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
                          >
                            Select volunteer
                          </button>
                        ) : null}
                      </div>

                      {isExpanded ? (
                        <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2 text-xs">
                          {Object.entries(match.explanation.scores).map(([factor, val]) => (
                            <div key={factor} className="space-y-0.5">
                              <div className="flex justify-between text-slate-700">
                                <span className="capitalize">{factor.replace('_', ' ')}</span>
                                <span className="font-mono-num">
                                  {Math.round(val.raw * 100)}% (w:{Math.round(val.weight * 100)}%)
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-slate-200">
                                <div
                                  className="h-full rounded-full bg-[#3B82F6]"
                                  style={{ width: `${Math.round(val.raw * 100)}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>

      {/* Assign Volunteer Modal */}
      {assignModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="assign-modal-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="assign-modal-title" className="text-lg font-bold text-slate-950">
              Assign Volunteer
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Select a volunteer from your organisation or paste a volunteer UUID.
            </p>

            <div className="mt-4 space-y-3">
              {volunteers.length > 0 ? (
                <div>
                  <label htmlFor="vol-select" className="block text-xs font-semibold text-slate-700">
                    Organisation volunteers
                  </label>
                  <select
                    id="vol-select"
                    value={volunteerIdInput}
                    onChange={(e) => setVolunteerIdInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Choose volunteer...</option>
                    {volunteers.map((v) => (
                      <option key={v.userId} value={v.userId}>
                        {v.fullName} ({v.email})
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div>
                <label htmlFor="vol-id" className="block text-xs font-semibold text-slate-700">
                  Volunteer User ID
                </label>
                <input
                  id="vol-id"
                  type="text"
                  value={volunteerIdInput}
                  onChange={(e) => setVolunteerIdInput(e.target.value)}
                  placeholder="22222222-2222-4222-8222-222222222203"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <label htmlFor="accept-min" className="block text-xs font-semibold text-slate-700">
                  Accept deadline (minutes)
                </label>
                <input
                  id="accept-min"
                  type="number"
                  min={5}
                  max={120}
                  value={acceptDeadlineMin}
                  onChange={(e) => setAcceptDeadlineMin(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAssignModalOpen(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!volunteerIdInput.trim() || assignMutation.isPending}
                onClick={() => assignMutation.mutate()}
                className="min-h-[42px] rounded-lg bg-[#EA580C] px-4 py-2 text-xs font-bold text-black disabled:opacity-50"
              >
                {assignMutation.isPending ? 'Assigning...' : 'Assign Task'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Cancel Reservation Modal */}
      {cancelModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="cancel-modal-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="cancel-modal-title" className="text-lg font-bold text-slate-950">
              Cancel Reservation
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              If the listing is still unexpired, it will reopen to other organisations.
            </p>
            <textarea
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Reason for cancellation (required)"
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelModalOpen(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Keep Reservation
              </button>
              <button
                type="button"
                disabled={cancelReason.trim().length < 2 || cancelMutation.isPending}
                onClick={() => cancelMutation.mutate()}
                className="min-h-[42px] rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                Confirm Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Report Pickup Failed Modal */}
      {failModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="fail-modal-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="fail-modal-title" className="flex items-center gap-2 text-lg font-bold text-slate-950">
              <AlertTriangle className="h-5 w-5 text-[#DC2626]" aria-hidden="true" />
              <span>Report Pickup Failed</span>
            </h2>
            <textarea
              rows={3}
              value={failReason}
              onChange={(e) => setFailReason(e.target.value)}
              placeholder="Describe why pickup failed (required)"
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFailModalOpen(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Dismiss
              </button>
              <button
                type="button"
                disabled={failReason.trim().length < 3 || failMutation.isPending}
                onClick={() => failMutation.mutate()}
                className="min-h-[42px] rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                Submit Report
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
