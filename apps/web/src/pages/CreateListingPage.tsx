import {
  ALLERGEN_ENUM,
  STORAGE_CONDITION_ENUM,
  UNIT_ENUM,
  validateQuantityAndMeals,
  validateSafetyDeclaration,
  type Allergen,
  type FoodUnit,
  type StorageCondition,
} from '@foodrescue/contracts';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Camera, MapPin, Save, Send, ShieldAlert } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { LeafletMap } from '../components/LeafletMap.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { api, generateIdempotencyKey } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import {
  ALLOWED_IMAGE_MIMES,
  CATEGORY_OPTIONS,
  formatAllergen,
  formatStorageCondition,
  toLocalDateTimeInput,
} from '../lib/format.js';

export default function CreateListingPage() {
  const navigate = useNavigate();
  const { session } = useAuth();
  const draftIdempKeyRef = useRef<string>(generateIdempotencyKey());
  const createdListingRef = useRef<{ id: string; version: number } | null>(null);

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => api.adminGetCategories(),
    enabled: Boolean(session),
  });
  const metaQuery = useQuery({
    queryKey: ['meta'],
    queryFn: () => api.meta(),
  });
  const uploadMaxBytes = metaQuery.data?.uploadMaxBytes ?? 5 * 1024 * 1024;
  const activeCategoryOptions = (categoriesQuery.data?.data ?? [])
    .filter((c) => c.isActive)
    .map((c) => ({ value: c.slug, label: c.label }));
  const categoryOptions =
    activeCategoryOptions.length > 0 ? activeCategoryOptions : [...CATEGORY_OPTIONS];

  const now = new Date();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('cooked_meals');
  const [quantity, setQuantity] = useState<string>('10');
  const [unit, setUnit] = useState<FoodUnit>('kg');
  const [estimatedMeals, setEstimatedMeals] = useState<string>('');
  const [storageCondition, setStorageCondition] = useState<StorageCondition>('hot_held');

  const [preparedAt, setPreparedAt] = useState<string>(() =>
    toLocalDateTimeInput(new Date(now.getTime() - 45 * 60_000)),
  );
  const [pickupStartAt, setPickupStartAt] = useState<string>(() =>
    toLocalDateTimeInput(new Date(now.getTime() + 15 * 60_000)),
  );
  const [pickupEndAt, setPickupEndAt] = useState<string>(() =>
    toLocalDateTimeInput(new Date(now.getTime() + 3 * 3_600_000)),
  );
  const [expiresAt, setExpiresAt] = useState<string>(() =>
    toLocalDateTimeInput(new Date(now.getTime() + 4 * 3_600_000)),
  );

  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [allergensNoneConfirmed, setAllergensNoneConfirmed] = useState(false);
  const [allergenOtherText, setAllergenOtherText] = useState('');
  const [handlingNotes, setHandlingNotes] = useState('');
  const [declarationAccepted, setDeclarationAccepted] = useState(false);

  const [latitude, setLatitude] = useState<number>(12.9784);
  const [longitude, setLongitude] = useState<number>(77.6408);
  const [coarseAreaLabel, setCoarseAreaLabel] = useState('Indiranagar Central');
  const [exactAddress, setExactAddress] = useState('');
  const [pickupInstructions, setPickupInstructions] = useState('');
  const [selectedPhotoFile, setSelectedPhotoFile] = useState<File | null>(null);
  const [photoPreviewName, setPhotoPreviewName] = useState<string | null>(null);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<unknown>(null);
  const [submittingMode, setSubmittingMode] = useState<'draft' | 'publish' | null>(null);

  const toggleAllergen = (code: Allergen) => {
    setAllergens((prev) => {
      const exists = prev.includes(code);
      const next = exists ? prev.filter((item) => item !== code) : [...prev, code];
      if (next.length > 0) {
        setAllergensNoneConfirmed(false);
      }
      return next;
    });
  };

  const handlePhotoChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file && !(ALLOWED_IMAGE_MIMES as readonly string[]).includes(file.type)) {
      setValidationError('Food photo must be JPEG, PNG, or WebP.');
      setSelectedPhotoFile(null);
      setPhotoPreviewName(null);
      return;
    }
    if (file && file.size > uploadMaxBytes) {
      setValidationError(`Food photo exceeds ${(uploadMaxBytes / (1024 * 1024)).toFixed(1)} MB limit.`);
      setSelectedPhotoFile(null);
      setPhotoPreviewName(null);
      return;
    }
    setValidationError(null);
    setSelectedPhotoFile(file);
    setPhotoPreviewName(file ? `${file.name} (${Math.ceil(file.size / 1024)} KB)` : null);
  };

  const uploadListingPhotoWithFallback = async (listingId: string, file: File) => {
    const mimeType = file.type as 'image/jpeg' | 'image/png' | 'image/webp';
    try {
      const presigned = await api.presignListingPhoto(
        listingId,
        { mimeType, byteSize: file.size },
        generateIdempotencyKey(),
      );
      const putRes = await fetch(presigned.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error(`Presigned PUT returned ${putRes.status}`);
      }
      await api.confirmListingPhoto(
        listingId,
        { objectKey: presigned.objectKey, mimeType },
        generateIdempotencyKey(),
      );
    } catch {
      await api.uploadListingPhotoMultipart(listingId, file);
    }
  };

  const submitListing = async (publishNow: boolean, skipPhoto = false) => {
    setValidationError(null);
    setApiError(null);

    const parsedQty = Number(quantity);
    const parsedMeals = estimatedMeals.trim() === '' ? null : Number(estimatedMeals);

    const qtyCheck = validateQuantityAndMeals({
      quantity: parsedQty,
      unit,
      estimatedMeals: parsedMeals,
    });
    if (!qtyCheck.ok) {
      setValidationError(qtyCheck.message);
      return;
    }

    const preparedDate = new Date(preparedAt);
    const expiresDate = new Date(expiresAt);
    const pickupStartDate = new Date(pickupStartAt);
    const pickupEndDate = new Date(pickupEndAt);

    if (publishNow) {
      const safetyCheck = validateSafetyDeclaration({
        preparedAt: preparedDate,
        expiresAt: expiresDate,
        pickupStartAt: pickupStartDate,
        pickupEndAt: pickupEndDate,
        storageCondition,
        allergens,
        allergensNoneConfirmed,
        allergenOtherText: allergenOtherText.trim() || null,
        declarationAccepted,
        handlingNotes: handlingNotes.trim() || null,
      });

      if (!safetyCheck.ok) {
        setValidationError(safetyCheck.message);
        return;
      }
    }

    if (!skipPhoto && selectedPhotoFile) {
      if (selectedPhotoFile.size > uploadMaxBytes) {
        setValidationError(`Food photo exceeds ${(uploadMaxBytes / (1024 * 1024)).toFixed(1)} MB limit.`);
        return;
      }
      if (!(ALLOWED_IMAGE_MIMES as readonly string[]).includes(selectedPhotoFile.type)) {
        setValidationError('Food photo must be JPEG, PNG, or WebP.');
        return;
      }
    }

    setSubmittingMode(publishNow ? 'publish' : 'draft');
    try {
      const created =
        createdListingRef.current ??
        (await api.createListing(
          {
            title: title.trim(),
            category,
            quantity: qtyCheck.quantity,
            unit: qtyCheck.unit,
            estimatedMeals: qtyCheck.estimatedMeals,
            storageCondition,
            preparedAt: preparedDate.toISOString(),
            expiresAt: expiresDate.toISOString(),
            pickupStartAt: pickupStartDate.toISOString(),
            pickupEndAt: pickupEndDate.toISOString(),
            allergens,
            allergensNoneConfirmed,
            allergenOtherText: allergenOtherText.trim() || null,
            handlingNotes: handlingNotes.trim() || null,
            declarationAccepted,
            latitude,
            longitude,
            coarseAreaLabel: coarseAreaLabel.trim() || null,
            exactAddress: exactAddress.trim(),
            pickupInstructions: pickupInstructions.trim() || null,
          },
          draftIdempKeyRef.current,
        ));
      createdListingRef.current = { id: created.id, version: created.version };

      if (!skipPhoto && selectedPhotoFile) {
        await uploadListingPhotoWithFallback(created.id, selectedPhotoFile);
      }

      if (publishNow) {
        await api.publishListing(created.id, created.version, generateIdempotencyKey());
      }

      navigate(`/listings/${created.id}`);
    } catch (err) {
      setApiError(err);
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitListing(true);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to="/listings"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to listings</span>
          </Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Post Surplus Food Listing
          </h1>
        </div>
      </div>

      <SafetyDisclaimerBanner />

      {validationError ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-950"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[#DC2626]" aria-hidden="true" />
          <div>
            <p className="font-semibold">Check required safety or quantity fields</p>
            <p className="mt-0.5">{validationError}</p>
          </div>
        </div>
      ) : null}

      {apiError ? <ApiErrorBanner error={apiError} /> : null}
      {apiError && createdListingRef.current && selectedPhotoFile ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <span>
            Draft saved (#{createdListingRef.current.id.slice(0, 8)}). Photo upload failed —
            retry upload or continue without photo.
          </span>
          <button
            type="button"
            onClick={() => void submitListing(false, true)}
            className="rounded-md border border-amber-700 bg-white px-3 py-1 font-bold text-amber-950"
          >
            Continue without photo
          </button>
        </div>
      ) : null}

      <form onSubmit={(e) => void handleFormSubmit(e)} className="space-y-6">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-slate-950">1. Surplus Food &amp; Quantity</h2>
          <p className="mt-1 text-xs text-slate-600">
            Quantity + unit are stored independently. Never convert weight into estimated meals.
          </p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="listing-title" className="block text-sm font-semibold text-slate-800">
                Listing title
              </label>
              <input
                id="listing-title"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Cooked vegetable pulao & dal trays"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="listing-category"
                className="block text-sm font-semibold text-slate-800"
              >
                Category
              </label>
              <select
                id="listing-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-[#2563EB] focus:outline-none"
              >
                {categoryOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="listing-storage"
                className="block text-sm font-semibold text-slate-800"
              >
                Storage condition
              </label>
              <select
                id="listing-storage"
                value={storageCondition}
                onChange={(e) => setStorageCondition(e.target.value as StorageCondition)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-[#2563EB] focus:outline-none"
              >
                {STORAGE_CONDITION_ENUM.map((sc) => (
                  <option key={sc} value={sc}>
                    {formatStorageCondition(sc)}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="listing-qty"
                  className="block text-sm font-semibold text-slate-800"
                >
                  Quantity
                </label>
                <input
                  id="listing-qty"
                  type="number"
                  step="0.1"
                  min="0.1"
                  required
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="listing-unit"
                  className="block text-sm font-semibold text-slate-800"
                >
                  Unit
                </label>
                <select
                  id="listing-unit"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as FoodUnit)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-[#2563EB] focus:outline-none"
                >
                  {UNIT_ENUM.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="listing-meals"
                className="block text-sm font-semibold text-slate-800"
              >
                Donor-estimated meals (optional)
              </label>
              <input
                id="listing-meals"
                type="number"
                min="1"
                step="1"
                value={estimatedMeals}
                onChange={(e) => setEstimatedMeals(e.target.value)}
                placeholder="Leave blank if unknown"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-sm font-semibold text-slate-800">
                Optional food photo
              </label>
              <label className="mt-1 flex min-h-[48px] cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700 hover:border-[#2563EB]">
                <span className="inline-flex items-center gap-2">
                  <Camera className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
                  <span>{photoPreviewName ?? 'Attach JPEG, PNG, or WebP photo'}</span>
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  aria-label="Upload listing food photo"
                  onChange={handlePhotoChange}
                  className="sr-only"
                />
              </label>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-slate-950">
            2. Mandatory Timing &amp; Allergen Declaration
          </h2>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="prepared-at" className="block text-sm font-semibold text-slate-800">
                Prepared at (not in future)
              </label>
              <input
                id="prepared-at"
                type="datetime-local"
                required
                value={preparedAt}
                onChange={(e) => setPreparedAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="expires-at" className="block text-sm font-semibold text-slate-800">
                Safe consumption / expiry deadline
              </label>
              <input
                id="expires-at"
                type="datetime-local"
                required
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="pickup-start" className="block text-sm font-semibold text-slate-800">
                Pickup window start
              </label>
              <input
                id="pickup-start"
                type="datetime-local"
                required
                value={pickupStartAt}
                onChange={(e) => setPickupStartAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="pickup-end" className="block text-sm font-semibold text-slate-800">
                Pickup window end
              </label>
              <input
                id="pickup-end"
                type="datetime-local"
                required
                value={pickupEndAt}
                onChange={(e) => setPickupEndAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-5">
            <p className="text-sm font-semibold text-slate-800">
              Allergens present (select all that apply, or confirm none)
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {ALLERGEN_ENUM.map((code) => {
                const checked = allergens.includes(code);
                return (
                  <label
                    key={code}
                    className={`flex min-h-[42px] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                      checked
                        ? 'border-amber-400 bg-amber-50 text-amber-950'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAllergen(code)}
                      className="h-4 w-4 accent-[#2563EB]"
                    />
                    <span>{formatAllergen(code)}</span>
                  </label>
                );
              })}
            </div>

            {allergens.includes('other') ? (
              <div className="mt-3">
                <label
                  htmlFor="allergen-other-text"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Specify other allergen
                </label>
                <input
                  id="allergen-other-text"
                  type="text"
                  maxLength={200}
                  value={allergenOtherText}
                  onChange={(e) => setAllergenOtherText(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            ) : null}

            <label className="mt-3 flex min-h-[44px] items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-950">
              <input
                type="checkbox"
                checked={allergensNoneConfirmed}
                onChange={(e) => {
                  setAllergensNoneConfirmed(e.target.checked);
                  if (e.target.checked) setAllergens([]);
                }}
                className="h-4 w-4 accent-emerald-700"
              />
              <span>No known listed allergens (donor confirmed)</span>
            </label>
          </div>

          <div className="mt-4">
            <label htmlFor="handling-notes" className="block text-sm font-semibold text-slate-800">
              Handling &amp; temperature notes (optional)
            </label>
            <textarea
              id="handling-notes"
              rows={2}
              maxLength={500}
              value={handlingNotes}
              onChange={(e) => setHandlingNotes(e.target.value)}
              placeholder="e.g., Stored in insulated Cambro containers; reheat above 74°C before serving."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#2563EB] focus:outline-none"
            />
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-950">3. Pickup Location &amp; Pin</h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Click the map to place pickup pin. Exact street address stays hidden until an NGO
                reserves.
              </p>
            </div>
            <span className="inline-flex items-center gap-1 font-mono-num text-xs font-semibold text-slate-700">
              <MapPin className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
              {latitude.toFixed(4)}, {longitude.toFixed(4)}
            </span>
          </div>

          <div className="mt-4">
            <LeafletMap
              center={[latitude, longitude]}
              zoom={13}
              markers={[
                {
                  id: 'draft-pin',
                  lat: latitude,
                  lng: longitude,
                  label: coarseAreaLabel || 'Pickup pin',
                  accent: 'primary',
                },
              ]}
              onPickLocation={(lat, lng) => {
                setLatitude(lat);
                setLongitude(lng);
              }}
              ariaLabel="Pick donor pickup coordinates on OpenStreetMap"
            />
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="lat-input" className="block text-xs font-semibold text-slate-700">
                Latitude (fallback)
              </label>
              <input
                id="lat-input"
                type="number"
                step="0.0001"
                value={latitude}
                onChange={(e) => setLatitude(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="lng-input" className="block text-xs font-semibold text-slate-700">
                Longitude (fallback)
              </label>
              <input
                id="lng-input"
                type="number"
                step="0.0001"
                value={longitude}
                onChange={(e) => setLongitude(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="coarse-label" className="block text-sm font-semibold text-slate-800">
                Coarse area label (visible before reserve)
              </label>
              <input
                id="coarse-label"
                type="text"
                maxLength={120}
                value={coarseAreaLabel}
                onChange={(e) => setCoarseAreaLabel(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="exact-address" className="block text-sm font-semibold text-slate-800">
                Exact pickup address (revealed after reserve)
              </label>
              <input
                id="exact-address"
                type="text"
                required
                minLength={3}
                maxLength={300}
                value={exactAddress}
                onChange={(e) => setExactAddress(e.target.value)}
                placeholder="100 Feet Road, Gate 2 Kitchen Dock"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="pickup-instructions"
                className="block text-sm font-semibold text-slate-800"
              >
                Pickup instructions (optional)
              </label>
              <input
                id="pickup-instructions"
                type="text"
                maxLength={500}
                value={pickupInstructions}
                onChange={(e) => setPickupInstructions(e.target.value)}
                placeholder="Ring loading dock bell; bring insulated crates."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <label className="mt-5 flex min-h-[48px] items-start gap-3 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] p-4 text-sm text-slate-900">
            <input
              type="checkbox"
              checked={declarationAccepted}
              onChange={(e) => setDeclarationAccepted(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#2563EB]"
            />
            <span>
              I confirm these timestamps, storage condition, and allergen disclosures are accurate. I
              understand FoodRescue is a coordination platform only and does not assure food safety.
            </span>
          </label>
        </section>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            disabled={submittingMode !== null}
            onClick={() => void submitListing(false)}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-lg border-2 border-[#2563EB] bg-white px-5 py-2.5 text-sm font-bold text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-60"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{submittingMode === 'draft' ? 'Saving Draft...' : 'Save Draft'}</span>
          </button>

          <button
            type="submit"
            disabled={submittingMode !== null}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-lg bg-[#EA580C] px-6 py-2.5 text-sm font-bold text-black hover:opacity-90 disabled:opacity-60"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>{submittingMode === 'publish' ? 'Publishing...' : 'Publish Listing'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
