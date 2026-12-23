import {
  ALLERGEN_ENUM,
  STORAGE_CONDITION_ENUM,
  type Allergen,
  type ListingStatus,
  type StorageCondition,
} from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { useQuery } from '@tanstack/react-query';
import { Filter, List, Lock, Map as MapIcon, MapPin, PlusCircle, Sliders } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AllergenChips } from '../components/AllergenChips.js';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { LeafletMap, type MapMarker } from '../components/LeafletMap.js';
import { QuantityDisplay } from '../components/QuantityDisplay.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { computeExpiryStatus } from '../lib/expiry.js';
import {
  CATEGORY_OPTIONS,
  formatAllergen,
  formatCategory,
  formatDateTimeShort,
  formatListingStatus,
  formatStorageCondition,
  haversineKm,
} from '../lib/format.js';
import type { AnyListing } from '../types/api.js';

const DEFAULT_CENTER: [number, number] = [12.955, 77.62];

export default function ListingsPage({ initialTab }: { initialTab?: 'feed' | 'mine' | 'claimed' } = {}) {
  const { session } = useAuth();
  const isDonor = session?.activeRole === 'donor';
  const isRecipientRole =
    session?.activeRole === 'ngo_coordinator' ||
    session?.activeRole === 'community_kitchen' ||
    session?.activeRole === 'org_admin';

  const defaultTab: 'feed' | 'mine' | 'claimed' =
    initialTab ?? (isDonor ? 'mine' : 'feed');

  const [viewMode, setViewMode] = useState<'split' | 'list' | 'map'>('split');
  const [scopeTab, setScopeTab] = useState<'feed' | 'mine' | 'claimed'>(defaultTab);
  const [statusFilter, setStatusFilter] = useState<ListingStatus | ''>(
    defaultTab === 'feed' ? 'published' : '',
  );

  useEffect(() => {
    if (initialTab) {
      setScopeTab(initialTab);
      setStatusFilter(initialTab === 'feed' ? 'published' : '');
      return;
    }
    const nextTab = isDonor ? 'mine' : 'feed';
    setScopeTab(nextTab);
    setStatusFilter(nextTab === 'feed' ? 'published' : '');
  }, [session?.activeOrganisationId, isDonor, initialTab]);

  const mineOnly = scopeTab === 'mine';
  const claimedByMe = scopeTab === 'claimed';

  const [category, setCategory] = useState<string>('');
  const [storageCondition, setStorageCondition] = useState<StorageCondition | ''>('');
  const [radiusKm, setRadiusKm] = useState<number>(15);
  const [expiryWindow, setExpiryWindow] = useState<'all' | '3h' | '1h'>('all');
  const [excludeAllergens, setExcludeAllergens] = useState<Allergen[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => api.adminGetCategories(),
    enabled: Boolean(session),
  });
  const activeCategoryOptions = (categoriesQuery.data?.data ?? [])
    .filter((c) => c.isActive)
    .map((c) => ({ value: c.slug, label: c.label }));
  const categoryOptions =
    activeCategoryOptions.length > 0 ? activeCategoryOptions : [...CATEGORY_OPTIONS];

  const expiresBeforeIso = useMemo(() => {
    if (expiryWindow === '1h') return new Date(Date.now() + 3_600_000).toISOString();
    if (expiryWindow === '3h') return new Date(Date.now() + 3 * 3_600_000).toISOString();
    return undefined;
  }, [expiryWindow]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [
      'listings',
      session?.activeOrganisationId,
      scopeTab,
      statusFilter,
      category,
      storageCondition,
      radiusKm,
      expiryWindow,
      excludeAllergens.join(','),
    ],
    queryFn: () =>
      api.listListings({
        status: statusFilter || undefined,
        mine: mineOnly || undefined,
        claimedByMe: claimedByMe || undefined,
        category: category || undefined,
        storage_condition: storageCondition || undefined,
        near_lat: mineOnly || claimedByMe ? undefined : DEFAULT_CENTER[0],
        near_lng: mineOnly || claimedByMe ? undefined : DEFAULT_CENTER[1],
        radius_km: mineOnly || claimedByMe ? undefined : radiusKm,
        exclude_allergens: excludeAllergens,
        expires_before: expiresBeforeIso,
        limit: 40,
      }),
    enabled: Boolean(session),
  });

  const listings = data?.data ?? [];

  const markers: MapMarker[] = useMemo(
    () =>
      listings.map((item) => {
        const exp = computeExpiryStatus(item.expiresAt);
        return {
          id: item.id,
          lat: item.latitude,
          lng: item.longitude,
          label: `${item.title} (${exp.shortLabel})`,
          accent:
            exp.tier === 'critical'
              ? 'critical'
              : exp.tier === 'urgent'
                ? 'urgent'
                : 'primary',
        };
      }),
    [listings],
  );

  const toggleExcludedAllergen = (code: Allergen) => {
    setExcludeAllergens((prev) =>
      prev.includes(code) ? prev.filter((a) => a !== code) : [...prev, code],
    );
  };

  const resetFilters = () => {
    setCategory('');
    setStorageCondition('');
    setRadiusKm(25);
    setExpiryWindow('all');
    setExcludeAllergens([]);
    const nextTab = isDonor ? 'mine' : 'feed';
    setScopeTab(nextTab);
    setStatusFilter(nextTab === 'feed' ? 'published' : '');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950">
            {claimedByMe
              ? 'My Organisation Reservations'
              : mineOnly
                ? 'Organisation Surplus Listings'
                : 'Surplus Food Feed'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Exact addresses stay redacted until an NGO or community kitchen reserves a listing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFiltersOpen((prev) => !prev)}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Filters</span>
          </button>

          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5" role="group" aria-label="View mode">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={cn(
                'inline-flex min-h-[36px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold',
                viewMode === 'list' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
              )}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
              <span>List</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={cn(
                'hidden min-h-[36px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold lg:inline-flex',
                viewMode === 'split' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
              )}
            >
              <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('map')}
              className={cn(
                'inline-flex min-h-[36px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold',
                viewMode === 'map' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
              )}
            >
              <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Map</span>
            </button>
          </div>

          {session?.activeRole === 'donor' || session?.activeRole === 'org_admin' ? (
            <Link
              to="/listings/new"
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#EA580C] px-4 py-2 text-xs font-bold text-black hover:opacity-90"
            >
              <PlusCircle className="h-4 w-4" aria-hidden="true" />
              <span>Post Surplus</span>
            </Link>
          ) : null}
        </div>
      </div>

      {/* Quick urgency & scope chips */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'all', label: 'All Expiries' },
            { id: '3h', label: 'Expiring < 3h' },
            { id: '1h', label: 'Critical < 1h' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setExpiryWindow(tab.id)}
            className={cn(
              'min-h-[36px] rounded-full border px-3 py-1 text-xs font-semibold transition-colors',
              expiryWindow === tab.id
                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
            )}
          >
            {tab.label}
          </button>
        ))}

        <div className="ml-auto inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-300 bg-white p-0.5">
          <button
            type="button"
            onClick={() => {
              setScopeTab('feed');
              setStatusFilter('published');
            }}
            className={cn(
              'min-h-[34px] rounded-md px-3 text-xs font-semibold',
              scopeTab === 'feed' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
            )}
          >
            Available Feed
          </button>
          {isRecipientRole ? (
            <button
              type="button"
              onClick={() => {
                setScopeTab('claimed');
                setStatusFilter('');
              }}
              className={cn(
                'min-h-[34px] rounded-md px-3 text-xs font-semibold',
                scopeTab === 'claimed' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
              )}
            >
              My Reservations
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setScopeTab('mine');
              setStatusFilter('');
            }}
            className={cn(
              'min-h-[34px] rounded-md px-3 text-xs font-semibold',
              scopeTab === 'mine' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-600',
            )}
          >
            My Organisation
          </button>
        </div>
      </div>

      {filtersOpen ? (
        <section className="rounded-xl border border-[#BFDBFE] bg-white p-5 shadow-sm">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="filter-status" className="block text-xs font-semibold text-slate-700">
                Status
              </label>
              <select
                id="filter-status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ListingStatus | '')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">All accessible</option>
                <option value="published">Published</option>
                <option value="draft">Draft</option>
                <option value="reserved">Reserved</option>
                <option value="pickup_assigned">Pickup Assigned</option>
                <option value="collected">Collected</option>
                <option value="delivered">Delivered</option>
                <option value="closed">Closed</option>
                <option value="expired">Expired</option>
              </select>
            </div>

            <div>
              <label htmlFor="filter-category" className="block text-xs font-semibold text-slate-700">
                Category
              </label>
              <select
                id="filter-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">All categories</option>
                {categoryOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="filter-storage" className="block text-xs font-semibold text-slate-700">
                Storage
              </label>
              <select
                id="filter-storage"
                value={storageCondition}
                onChange={(e) => setStorageCondition(e.target.value as StorageCondition | '')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">Any storage</option>
                {STORAGE_CONDITION_ENUM.map((sc) => (
                  <option key={sc} value={sc}>
                    {formatStorageCondition(sc)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="filter-radius" className="block text-xs font-semibold text-slate-700">
                Search radius: <span className="font-mono-num">{radiusKm} km</span>
              </label>
              <input
                id="filter-radius"
                type="range"
                min={1}
                max={50}
                value={radiusKm}
                onChange={(e) => setRadiusKm(Number(e.target.value))}
                className="mt-2.5 w-full accent-[#2563EB]"
              />
            </div>
          </div>

          <div className="mt-4">
            <p className="text-xs font-semibold text-slate-700">Exclude allergens</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ALLERGEN_ENUM.map((code) => {
                const active = excludeAllergens.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => toggleExcludedAllergen(code)}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-xs font-medium',
                      active
                        ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1E40AF]'
                        : 'border-slate-200 bg-slate-50 text-slate-700',
                    )}
                  >
                    {formatAllergen(code)}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {error ? <ApiErrorBanner error={error} onRetry={() => void refetch()} /> : null}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="h-48 animate-pulse rounded-xl border border-slate-200 bg-white p-5"
            />
          ))}
        </div>
      ) : listings.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-base font-semibold text-slate-900">
            No listings match within {radiusKm} km
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Widen the search radius, clear excluded allergens, or post new surplus food.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-4 inline-flex min-h-[44px] items-center rounded-lg border-2 border-[#2563EB] px-4 py-2 text-sm font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div
          className={cn(
            'grid gap-6',
            viewMode === 'split' ? 'lg:grid-cols-12' : 'grid-cols-1',
          )}
        >
          {viewMode !== 'map' ? (
            <div
              className={cn(
                'space-y-4',
                viewMode === 'split' ? 'lg:col-span-7' : 'col-span-1',
              )}
            >
              {listings.map((item: AnyListing) => {
                const distanceKm = haversineKm(
                  DEFAULT_CENTER[0],
                  DEFAULT_CENTER[1],
                  item.latitude,
                  item.longitude,
                );
                const hasExact = 'exactAddress' in item && Boolean(item.exactAddress);

                return (
                  <article
                    key={item.id}
                    onMouseEnter={() => setSelectedId(item.id)}
                    className={cn(
                      'rounded-xl border bg-white p-5 shadow-sm transition-all duration-150 hover:shadow-md',
                      selectedId === item.id ? 'border-[#2563EB]' : 'border-slate-200',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-800">
                            {formatCategory(item.category)}
                          </span>
                          <span className="rounded bg-[#EFF6FF] px-2 py-0.5 text-[#1E40AF]">
                            {formatListingStatus(item.status)}
                          </span>
                          <span className="font-mono-num text-slate-500">
                            {distanceKm.toFixed(1)} km away
                          </span>
                        </div>
                        <h2 className="mt-2 text-lg font-bold text-slate-950">
                          <Link to={`/listings/${item.id}`} className="hover:text-[#2563EB]">
                            {item.title}
                          </Link>
                        </h2>
                        <p className="text-xs text-slate-600">{item.donorDisplayName}</p>
                      </div>

                      <ExpiryBadge expiresAt={item.expiresAt} />
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <QuantityDisplay
                        quantity={item.quantity}
                        unit={item.unit}
                        estimatedMeals={item.estimatedMeals}
                      />
                      <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700">
                        {formatStorageCondition(item.storageCondition)}
                      </span>
                    </div>

                    <div className="mt-3">
                      <AllergenChips
                        allergens={item.allergens}
                        allergensNoneConfirmed={item.allergensNoneConfirmed}
                      />
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
                      <div className="flex items-center gap-1.5">
                        {hasExact ? (
                          <>
                            <MapPin className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
                            <span className="font-medium text-slate-800">
                              {(item as { exactAddress: string }).exactAddress}
                            </span>
                          </>
                        ) : (
                          <>
                            <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                            <span>
                              {item.coarseAreaLabel ?? 'Zone approximate'} · Contact revealed after
                              reservation
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="tabular-nums">
                          Pickup by {formatDateTimeShort(item.pickupEndAt)}
                        </span>
                        <Link
                          to={`/listings/${item.id}`}
                          className="inline-flex min-h-[36px] items-center rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-bold text-white hover:opacity-95"
                        >
                          Inspect
                        </Link>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}

          {viewMode !== 'list' ? (
            <div
              className={cn(
                viewMode === 'split' ? 'lg:sticky lg:top-20 lg:col-span-5 lg:self-start' : 'col-span-1',
              )}
            >
              <LeafletMap
                center={DEFAULT_CENTER}
                zoom={12}
                markers={markers}
                radiusKm={radiusKm}
                selectedId={selectedId}
                onSelectMarker={(id) => setSelectedId(id)}
                className={viewMode === 'map' ? 'h-[520px]' : 'h-[480px]'}
                ariaLabel="Map of surplus food listings"
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
