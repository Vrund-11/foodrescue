import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, CheckCircle2, Clock, Scale, Utensils } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatListingStatus, formatQuantity } from '../lib/format.js';

type RangePreset = '7d' | '30d' | '90d';

export default function ImpactPage() {
  const { session } = useAuth();
  const [preset, setPreset] = useState<RangePreset>('30d');

  const { fromIso, toIso } = useMemo(() => {
    const now = new Date();
    const days = preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
    const from = new Date(now.getTime() - days * 86_400_000);
    return { fromIso: from.toISOString(), toIso: now.toISOString() };
  }, [preset]);

  const donationsQuery = useQuery({
    queryKey: ['dashboard', 'donations', session?.activeOrganisationId],
    queryFn: () => api.getDashboardDonations(),
    enabled: Boolean(session),
  });

  const impactQuery = useQuery({
    queryKey: ['dashboard', 'impact', session?.activeOrganisationId, preset],
    queryFn: () => api.getDashboardImpact(fromIso, toIso),
    enabled: Boolean(session),
  });

  const impact = impactQuery.data;
  const donations = donationsQuery.data;
  const activeError = impactQuery.error ?? donationsQuery.error;

  const statusRows = donations ? Object.entries(donations.countsByStatus) : [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <Activity className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Impact &amp; Live Dispatch Telemetry</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Physical quantities are grouped by canonical unit. Donor meal estimates are reported
            separately without unit conversion.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-1" role="group" aria-label="Impact date range">
          {(['7d', '30d', '90d'] as const).map((range) => (
            <button
              key={range}
              type="button"
              onClick={() => setPreset(range)}
              className={`min-h-[36px] rounded-md px-3 text-xs font-bold ${
                preset === range
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              Last {range}
            </button>
          ))}
        </div>
      </div>

      <SafetyDisclaimerBanner />

      {activeError ? (
        <ApiErrorBanner
          error={activeError}
          onRetry={() => {
            void impactQuery.refetch();
            void donationsQuery.refetch();
          }}
        />
      ) : null}

      {impactQuery.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl bg-white" />
          ))}
        </div>
      ) : impact ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Delivered Listings</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono-num text-3xl font-extrabold text-slate-950">
                {impact.deliveredListings}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Expiring &lt; 60m</span>
                <AlertTriangle className="h-4 w-4 text-[#EA580C]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono-num text-3xl font-extrabold text-slate-950">
                {donations?.expiringSoonCount ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Avg Delivery Time</span>
                <Clock className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono-num text-3xl font-extrabold text-slate-950">
                {impact.avgDeliveryMinutes !== null
                  ? `${impact.avgDeliveryMinutes.toFixed(1)}m`
                  : '—'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Expired / Failed</span>
                <AlertTriangle className="h-4 w-4 text-[#DC2626]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono-num text-3xl font-extrabold text-slate-950">
                {impact.expiredListings} / {impact.failedPickups}
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
              <div className="flex items-center gap-2">
                <Scale className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
                <h2 className="text-base font-bold text-slate-950">
                  Rescued Quantity by Canonical Unit
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Each unit is aggregated independently — kilograms, trays, packets, and litres are
                never merged.
              </p>

              {impact.quantityRescuedByUnit.length === 0 ? (
                <div className="mt-6 rounded-lg bg-slate-50 p-8 text-center text-sm text-slate-600">
                  No delivered surplus recorded in this range yet.
                </div>
              ) : (
                <>
                  <div className="mt-4 h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={impact.quantityRescuedByUnit}
                        margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="unit" tick={{ fontSize: 12, fill: '#334155' }} />
                        <YAxis tick={{ fontSize: 12, fill: '#334155' }} />
                        <Tooltip
                          formatter={(value: number | string) => [String(value), 'Quantity']}
                        />
                        <Bar dataKey="total" fill="#2563EB" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="mt-4 grid gap-2 sm:grid-cols-3">
                    {impact.quantityRescuedByUnit.map((row) => (
                      <div
                        key={row.unit}
                        className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/60 p-3"
                      >
                        <p className="font-mono-num text-lg font-bold text-slate-950">
                          {formatQuantity(row.total, row.unit)}
                        </p>
                        <p className="text-xs text-slate-600">
                          {row.listingCount} {row.listingCount === 1 ? 'listing' : 'listings'}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            <div className="space-y-6 lg:col-span-5">
              <section className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/70 p-6 shadow-sm">
                <div className="flex items-center gap-2">
                  <Utensils className="h-5 w-5 text-[#EA580C]" aria-hidden="true" />
                  <h2 className="text-base font-bold text-slate-950">
                    Donor-Provided Meal Estimates
                  </h2>
                </div>
                <p className="mt-3 font-mono-num text-4xl font-extrabold text-slate-950">
                  {impact.estimatedMeals.donorProvidedTotal}
                </p>
                <p className="mt-1 text-xs font-semibold text-slate-700">
                  Reported across {impact.estimatedMeals.listingsWithEstimate} listings (
                  {impact.estimatedMeals.listingsWithoutEstimate} listings had no meal estimate)
                </p>
                <p className="mt-3 rounded-lg border border-[#BFDBFE] bg-white p-3 text-xs text-slate-700">
                  {impact.estimatedMeals.note}
                </p>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
                <h2 className="text-base font-bold text-slate-950">Current Queue by Status</h2>
                {statusRows.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-600">No active status counts.</p>
                ) : (
                  <ul className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    {statusRows.map(([status, count]) => (
                      <li
                        key={status}
                        className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2"
                      >
                        <span className="font-medium text-slate-700">
                          {formatListingStatus(status as Parameters<typeof formatListingStatus>[0])}
                        </span>
                        <span className="font-mono-num font-bold text-slate-950">{count ?? 0}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
