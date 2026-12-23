import type { PickupStatus } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  MapPin,
  Navigation,
  Phone,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { api, generateIdempotencyKey } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import {
  ALLOWED_PROOF_MIMES,
  buildOsmDirectionsUrl,
  formatDateTimeShort,
  formatPickupStatus,
  sha256Hex,
} from '../lib/format.js';

const STEPPER_STEPS: { status: PickupStatus; label: string }[] = [
  { status: 'assigned', label: 'Assigned' },
  { status: 'accepted', label: 'Accepted' },
  { status: 'arrived', label: 'Arrived' },
  { status: 'collected', label: 'Collected' },
  { status: 'delivered', label: 'Delivered' },
];

export default function PickupDetailPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const { session } = useAuth();
  const queryClient = useQueryClient();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [proofUploaded, setProofUploaded] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const proofIdempRef = useRef<string>(generateIdempotencyKey());
  const [proofUrls, setProofUrls] = useState<Record<string, string>>({});

  const [failModalOpen, setFailModalOpen] = useState(false);
  const [failReason, setFailReason] = useState('');

  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignVolunteerId, setReassignVolunteerId] = useState('');
  const [cancelResOpen, setCancelResOpen] = useState(false);
  const [cancelResReason, setCancelResReason] = useState('');

  const metaQuery = useQuery({
    queryKey: ['meta'],
    queryFn: () => api.meta(),
  });
  const uploadMaxBytes = metaQuery.data?.uploadMaxBytes ?? 5 * 1024 * 1024;
  const requireDeliveryProof = metaQuery.data?.requireDeliveryProof ?? true;

  const taskQuery = useQuery({
    queryKey: ['pickup-task', taskId, session?.activeOrganisationId],
    queryFn: () => api.getPickupTask(taskId!),
    enabled: Boolean(session && taskId),
  });

  const proofsQuery = useQuery({
    queryKey: ['pickup-task-proofs', taskId, session?.activeOrganisationId],
    queryFn: () => api.listTaskProofs(taskId!),
    enabled: Boolean(session && taskId),
  });

  const task = taskQuery.data?.task;
  const isAssignedVolunteer = Boolean(
    session && task && (session.user.id === task.volunteerId || session.activeRole === 'volunteer'),
  );
  const isCoordinator = Boolean(
    session &&
      task &&
      session.activeOrganisationId === task.recipientOrganisationId &&
      ['ngo_coordinator', 'community_kitchen', 'org_admin'].includes(session.activeRole),
  );
  const isDonorViewer = Boolean(
    session && task && session.activeRole === 'donor',
  );

  const membersQuery = useQuery({
    queryKey: ['org-members', session?.activeOrganisationId],
    queryFn: () => api.listMembers(session!.activeOrganisationId),
    enabled: Boolean(session && isCoordinator),
  });
  const activeVolunteers = (membersQuery.data?.data ?? []).filter(
    (m) => m.role === 'volunteer' && m.status === 'active',
  );

  const proofsList = proofsQuery.data?.data ?? [];
  const serverProofConfirmed = proofsList.some(
    (p) => p.type === 'delivery_photo' && p.confirmedAt !== null,
  );
  const effectiveProofUploaded = !requireDeliveryProof || proofUploaded || serverProofConfirmed;

  useEffect(() => {
    let cancelled = false;
    async function loadUrls() {
      if (!taskId || proofsList.length === 0) return;
      const next: Record<string, string> = {};
      for (const p of proofsList) {
        if (p.confirmedAt && p.mimeType.startsWith('image/')) {
          try {
            const res = await api.getProofDownloadUrl(taskId, p.id);
            next[p.id] = res.downloadUrl;
          } catch {
            // ignore inaccessible presign
          }
        }
      }
      if (!cancelled) setProofUrls(next);
    }
    void loadUrls();
    return () => {
      cancelled = true;
    };
  }, [taskId, proofsList]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['pickup-task', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['pickup-task-proofs', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['pickup-tasks'] });
    void queryClient.invalidateQueries({ queryKey: ['listings'] });
    void queryClient.invalidateQueries({ queryKey: ['listing'] });
  };

  const acceptMutation = useMutation({
    mutationFn: () => api.acceptPickupTask(taskId!, task!.version, generateIdempotencyKey()),
    onSuccess: invalidate,
  });

  const rejectMutation = useMutation({
    mutationFn: () => api.rejectPickupTask(taskId!, generateIdempotencyKey()),
    onSuccess: invalidate,
  });

  const arriveMutation = useMutation({
    mutationFn: () => api.arrivePickupTask(taskId!, generateIdempotencyKey()),
    onSuccess: invalidate,
  });

  const collectMutation = useMutation({
    mutationFn: () => api.collectPickupTask(taskId!, generateIdempotencyKey()),
    onSuccess: invalidate,
  });

  const deliverMutation = useMutation({
    mutationFn: () => api.deliverPickupTask(taskId!, generateIdempotencyKey()),
    onSuccess: invalidate,
  });

  const failMutation = useMutation({
    mutationFn: () => api.failPickupTask(taskId!, failReason.trim(), generateIdempotencyKey()),
    onSuccess: () => {
      setFailModalOpen(false);
      setFailReason('');
      invalidate();
    },
  });

  const reassignMutation = useMutation({
    mutationFn: () =>
      api.assignPickupTask(
        task!.listingId,
        { volunteerId: reassignVolunteerId, acceptDeadlineMinutes: 15 },
        generateIdempotencyKey(),
      ),
    onSuccess: () => {
      setReassignOpen(false);
      invalidate();
    },
  });

  const cancelReservationMutation = useMutation({
    mutationFn: () =>
      api.cancelReservation(task!.listingId, cancelResReason.trim(), generateIdempotencyKey()),
    onSuccess: () => {
      setCancelResOpen(false);
      setCancelResReason('');
      invalidate();
    },
  });

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!(ALLOWED_PROOF_MIMES as readonly string[]).includes(file.type)) {
      setUploadError('Unsupported file type. Select a JPEG, PNG, WebP image or PDF.');
      setSelectedFile(null);
      return;
    }
    if (file.size > uploadMaxBytes) {
      setUploadError(
        `File exceeds maximum size of ${(uploadMaxBytes / (1024 * 1024)).toFixed(1)} MB.`,
      );
      setSelectedFile(null);
      return;
    }
    setUploadError(null);
    setProofUploaded(false);
    proofIdempRef.current = generateIdempotencyKey();
    setSelectedFile(file);
    if (file.type.startsWith('image/')) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(file);
      });
    } else {
      setPreviewUrl(null);
    }
  };

  const handleUploadProof = async () => {
    if (!selectedFile || !taskId) return;
    setUploadError(null);
    if (!(ALLOWED_PROOF_MIMES as readonly string[]).includes(selectedFile.type)) {
      setUploadError('Unsupported file type. Allowed: JPEG, PNG, WebP, or PDF.');
      return;
    }
    if (selectedFile.size > uploadMaxBytes) {
      setUploadError(
        `File exceeds maximum size of ${(uploadMaxBytes / (1024 * 1024)).toFixed(1)} MB.`,
      );
      return;
    }

    const mimeType = selectedFile.type as
      | 'image/jpeg'
      | 'image/png'
      | 'image/webp'
      | 'application/pdf';

    setUploading(true);
    try {
      const checksumSha256 = await sha256Hex(selectedFile);
      const presigned = await api.presignProof(
        taskId,
        {
          type: 'delivery_photo',
          mimeType,
          byteSize: selectedFile.size,
          checksumSha256,
        },
        proofIdempRef.current,
      );

      let uploadedViaPresign = false;
      try {
        const putRes = await fetch(presigned.uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': mimeType,
            ...(presigned.headers ?? {}),
          },
          body: selectedFile,
        });
        if (putRes.ok) {
          await api.confirmProof(
            taskId,
            presigned.proof.id,
            checksumSha256,
            generateIdempotencyKey(),
          );
          uploadedViaPresign = true;
        }
      } catch {
        // Fallback to API multipart proxy below
      }

      if (!uploadedViaPresign) {
        await api.uploadProofMultipart(taskId, selectedFile, 'delivery_photo');
      }

      setProofUploaded(true);
      void queryClient.invalidateQueries({ queryKey: ['pickup-task-proofs', taskId] });
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? `${err.message} — tap Retry Upload (same idempotency key preserved).`
          : 'Upload failed — tap Retry Upload.',
      );
    } finally {
      setUploading(false);
    }
  };

  if (taskQuery.isLoading) {
    return <div className="mx-auto h-96 max-w-md animate-pulse rounded-xl bg-white" />;
  }

  if (!task) {
    return (
      <div className="mx-auto max-w-md space-y-4">
        <Link to="/pickups" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB]">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to pickup queue</span>
        </Link>
        {taskQuery.error ? <ApiErrorBanner error={taskQuery.error} onRetry={() => void taskQuery.refetch()} /> : null}
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
          Pickup task not found or already reassigned.
        </div>
      </div>
    );
  }

  const currentIdx = STEPPER_STEPS.findIndex((s) => s.status === task.status);
  const isTerminalOutcome = ['rejected', 'failed', 'reassigned', 'cancelled'].includes(task.status);
  const activeErr =
    acceptMutation.error ??
    rejectMutation.error ??
    arriveMutation.error ??
    collectMutation.error ??
    deliverMutation.error ??
    failMutation.error;

  const lat = task.latitude ?? task.listing?.latitude ?? null;
  const lng = task.longitude ?? task.listing?.longitude ?? null;

  return (
    <div className="mx-auto max-w-md space-y-5 pb-12">
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/pickups"
          className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#2563EB]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Queue</span>
        </Link>
        <span className="rounded-md bg-[#EFF6FF] px-3 py-1 text-xs font-bold text-[#1E40AF]">
          {formatPickupStatus(task.status)}
        </span>
      </div>

      {/* Mobile Progress Stepper */}
      <nav aria-label="Pickup workflow progress" className="rounded-xl border border-[#BFDBFE] bg-white p-4">
        <ol className="grid grid-cols-5 gap-1">
          {STEPPER_STEPS.map((step, idx) => {
            const done = currentIdx >= idx;
            return (
              <li key={step.status} className="flex flex-col items-center text-center">
                <span
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
                    done ? 'bg-[#2563EB] text-white' : 'bg-slate-200 text-slate-600',
                  )}
                >
                  {idx + 1}
                </span>
                <span className="mt-1 text-[10px] font-semibold text-slate-700">{step.label}</span>
              </li>
            );
          })}
        </ol>
      </nav>

      {isTerminalOutcome ? (
        <div
          role="status"
          className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-semibold text-red-950"
        >
          <p>
            This pickup task is in terminal status:{' '}
            <span className="font-bold">{formatPickupStatus(task.status)}</span>.
          </p>
          {task.failureReason ? <p className="mt-1 font-normal">Reason: {task.failureReason}</p> : null}
        </div>
      ) : null}

      {task.status === 'assigned' ? (
        <div className="flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950">
          <span>Offer accept deadline</span>
          <ExpiryBadge expiresAt={task.acceptDeadlineAt} compact />
        </div>
      ) : null}

      {activeErr ? <ApiErrorBanner error={activeErr} onRetry={invalidate} /> : null}

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h1 className="text-xl font-bold text-slate-950">
          {task.listing?.title ?? `Pickup Task #${task.id.slice(0, 8)}`}
        </h1>

        <div className="space-y-2 text-sm text-slate-700">
          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB]" aria-hidden="true" />
            <span>{task.exactAddress ?? task.listing?.exactAddress ?? 'Donor pickup dock'}</span>
          </div>
          {task.pickupInstructions ?? task.listing?.pickupInstructions ? (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              {task.pickupInstructions ?? task.listing?.pickupInstructions}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-2">
          {typeof lat === 'number' && typeof lng === 'number' ? (
            <a
              href={buildOsmDirectionsUrl(lat, lng)}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-lg border-2 border-[#2563EB] bg-white px-3 py-2 text-xs font-bold text-[#2563EB]"
            >
              <Navigation className="h-4 w-4" aria-hidden="true" />
              <span>OSM Directions</span>
            </a>
          ) : (
            <div className="flex min-h-[48px] items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-500">
              Coordinates unavailable
            </div>
          )}

          {task.donorContact?.phone ? (
            <a
              href={`tel:${task.donorContact.phone}`}
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-900"
            >
              <Phone className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
              <span>Call Donor</span>
            </a>
          ) : (
            <div className="flex min-h-[48px] items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-500">
              Phone unavailable
            </div>
          )}
        </div>
      </section>

      <SafetyDisclaimerBanner compact />

      {proofsList.length > 0 ? (
        <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-bold text-slate-950">Uploaded Proofs ({proofsList.length})</h2>
          <ul className="space-y-2">
            {proofsList.map((p) => (
              <li key={p.id} className="rounded-lg border border-slate-200 p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{p.type} · {p.mimeType}</span>
                  <span className="text-slate-500">
                    {p.confirmedAt ? `Confirmed ${formatDateTimeShort(p.confirmedAt)}` : 'Pending'}
                  </span>
                </div>
                {proofUrls[p.id] ? (
                  <img
                    src={proofUrls[p.id]}
                    alt={`Handoff proof ${p.type}`}
                    className="mt-2 h-36 w-full rounded-lg object-cover"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {isCoordinator ? (
        <section className="space-y-3 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-5">
          <h2 className="text-sm font-bold text-slate-950">Coordinator Dispatch Controls</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <Link
              to={`/listings/${task.listingId}`}
              className="flex min-h-[44px] items-center justify-center rounded-lg border border-[#2563EB] bg-white px-3 py-2 text-xs font-bold text-[#2563EB]"
            >
              Inspect Listing
            </Link>
            {(task.status === 'assigned' || task.status === 'accepted') ? (
              <button
                type="button"
                onClick={() => setReassignOpen(true)}
                className="flex min-h-[44px] items-center justify-center rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-bold text-white"
              >
                Reassign Volunteer
              </button>
            ) : null}
            {['assigned', 'accepted', 'arrived'].includes(task.status) ? (
              <button
                type="button"
                onClick={() => setCancelResOpen(true)}
                className="flex min-h-[44px] items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700"
              >
                Cancel Reservation
              </button>
            ) : null}
            {['assigned', 'accepted', 'arrived', 'collected'].includes(task.status) ? (
              <button
                type="button"
                onClick={() => setFailModalOpen(true)}
                className="flex min-h-[44px] items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700"
              >
                Mark No-Show / Fail
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {isDonorViewer ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700">
          Read-only donor tracking view.{' '}
          <Link to={`/listings/${task.listingId}`} className="font-bold text-[#2563EB] hover:underline">
            Return to listing details →
          </Link>
        </section>
      ) : null}

      {/* Mobile-first >=48px volunteer step actions */}
      {isAssignedVolunteer && !isCoordinator && !isDonorViewer ? (
        <section className="space-y-3">
          {task.status === 'assigned' ? (
            <>
              <button
                type="button"
                disabled={acceptMutation.isPending}
                onClick={() => acceptMutation.mutate()}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#EA580C] px-5 py-3 text-base font-bold text-black shadow-sm"
              >
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                <span>{acceptMutation.isPending ? 'Accepting...' : 'Accept Pickup'}</span>
              </button>
              <button
                type="button"
                disabled={rejectMutation.isPending}
                onClick={() => rejectMutation.mutate()}
                className="flex min-h-[48px] w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-800"
              >
                Decline Offer
              </button>
            </>
          ) : null}

          {task.status === 'accepted' ? (
            <button
              type="button"
              disabled={arriveMutation.isPending}
              onClick={() => arriveMutation.mutate()}
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#EA580C] px-5 py-3 text-base font-bold text-black shadow-sm"
            >
              <span>{arriveMutation.isPending ? 'Updating...' : "I've Arrived at Pickup"}</span>
            </button>
          ) : null}

          {task.status === 'arrived' ? (
            <button
              type="button"
              disabled={collectMutation.isPending}
              onClick={() => collectMutation.mutate()}
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#EA580C] px-5 py-3 text-base font-bold text-black shadow-sm"
            >
              <span>
                {collectMutation.isPending ? 'Confirming...' : 'Inspect & Mark Collected'}
              </span>
            </button>
          ) : null}

          {task.status === 'collected' ? (
            <div className="space-y-4 rounded-xl border border-[#BFDBFE] bg-white p-5">
              <h2 className="text-sm font-bold text-slate-950">Handoff Proof Upload</h2>
              <p className="text-xs text-slate-600">
                Capture a delivery handoff photo before completing delivery.
              </p>

              <label className="flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#2563EB] bg-[#EFF6FF] px-4 py-3 text-sm font-bold text-[#1E40AF]">
                <Camera className="h-5 w-5" aria-hidden="true" />
                <span>{selectedFile ? 'Retake Proof Photo' : 'Capture Handoff Photo'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  capture="environment"
                  aria-label="Capture or upload handoff proof photo"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>

              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Selected handoff proof preview"
                  className="h-44 w-full rounded-lg border border-slate-200 object-cover"
                />
              ) : null}

              {uploadError ? (
                <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                  {uploadError}
                </div>
              ) : null}

              {selectedFile && !effectiveProofUploaded ? (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => void handleUploadProof()}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 py-3 text-sm font-bold text-white"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>{uploading ? 'Uploading & verifying...' : 'Upload & Confirm Proof'}</span>
                </button>
              ) : null}

              {effectiveProofUploaded ? (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {requireDeliveryProof
                      ? 'Proof confirmed and checksum verified.'
                      : 'Delivery proof optional per platform configuration.'}
                  </span>
                </div>
              ) : null}

              <button
                type="button"
                disabled={!effectiveProofUploaded || deliverMutation.isPending}
                onClick={() => deliverMutation.mutate()}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#EA580C] px-5 py-3 text-base font-bold text-black disabled:opacity-50"
              >
                <span>{deliverMutation.isPending ? 'Completing...' : 'Mark Delivered'}</span>
              </button>
            </div>
          ) : null}

          {['assigned', 'accepted', 'arrived', 'collected'].includes(task.status) ? (
            <button
              type="button"
              onClick={() => setFailModalOpen(true)}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-red-300 bg-white px-4 py-2.5 text-sm font-bold text-red-700"
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              <span>Report Issue / Fail</span>
            </button>
          ) : null}
        </section>
      ) : null}

      {reassignOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="reassign-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="reassign-title" className="text-lg font-bold text-slate-950">Reassign Volunteer</h2>
            <select
              value={reassignVolunteerId}
              onChange={(e) => setReassignVolunteerId(e.target.value)}
              className="mt-3 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Choose active volunteer...</option>
              {activeVolunteers.map((v) => (
                <option key={v.userId} value={v.userId}>
                  {v.fullName} ({v.email})
                </option>
              ))}
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReassignOpen(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!reassignVolunteerId || reassignMutation.isPending}
                onClick={() => reassignMutation.mutate()}
                className="min-h-[42px] rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                Confirm Reassign
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {cancelResOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="cancel-res-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="cancel-res-title" className="text-lg font-bold text-slate-950">Cancel Reservation</h2>
            <textarea
              rows={3}
              value={cancelResReason}
              onChange={(e) => setCancelResReason(e.target.value)}
              placeholder="Reason for cancellation (required)"
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelResOpen(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Keep Reservation
              </button>
              <button
                type="button"
                disabled={cancelResReason.trim().length < 2 || cancelReservationMutation.isPending}
                onClick={() => cancelReservationMutation.mutate()}
                className="min-h-[42px] rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                Confirm Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {failModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="task-fail-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="task-fail-title" className="text-lg font-bold text-slate-950">
              Report Pickup Issue
            </h2>
            <textarea
              rows={3}
              value={failReason}
              onChange={(e) => setFailReason(e.target.value)}
              placeholder="Explain why pickup or delivery cannot proceed"
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFailModalOpen(false)}
                className="min-h-[44px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={failReason.trim().length < 3 || failMutation.isPending}
                onClick={() => failMutation.mutate()}
                className="min-h-[44px] rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                Submit Failure
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
