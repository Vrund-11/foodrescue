import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  MapPin,
  ShieldCheck,
  Truck,
  UtensilsCrossed,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AllergenChips } from '../components/AllergenChips.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { QuantityDisplay } from '../components/QuantityDisplay.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { useAuth } from '../lib/auth.js';

const PREVIEW_EXPIRY_ISO = new Date(Date.now() + 105 * 60_000).toISOString();

export default function LandingPage() {
  const { session } = useAuth();
  const primaryHref = session ? '/listings' : '/login';
  const primaryLabel = session ? 'Open Dispatch Board' : 'Start Coordinating';

  return (
    <div className="bg-[#F8FAFC] text-slate-900">
      <section className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-7xl flex-col justify-center px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid items-center gap-12 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1 text-xs font-semibold text-[#1E40AF]">
              <Clock className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
              <span>Real-time surplus food dispatch</span>
            </div>

            <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-slate-950 sm:text-5xl lg:text-6xl">
              Move edible surplus before the clock runs out.
            </h1>

            <p className="mt-5 max-w-xl text-lg leading-relaxed text-slate-700">
              FoodRescue connects kitchens with surplus food to nearby NGOs and verified volunteer
              drivers through atomic reservations, explicit allergen disclosures, and mobile proof
              of handoff.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link
                to={primaryHref}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-lg bg-[#EA580C] px-6 py-3 text-base font-bold text-black shadow-sm transition-transform duration-150 hover:-translate-y-0.5 hover:opacity-95"
              >
                <span>{primaryLabel}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>

            <div className="mt-8 grid grid-cols-3 gap-4 border-t border-slate-200 pt-6">
              <div>
                <p className="font-mono-num text-xl font-bold text-slate-950">15m+</p>
                <p className="mt-1 text-xs font-medium text-slate-600">Minimum publish buffer</p>
              </div>
              <div>
                <p className="font-mono-num text-xl font-bold text-slate-950">1:1</p>
                <p className="mt-1 text-xs font-medium text-slate-600">Atomic claim lock</p>
              </div>
              <div>
                <p className="font-mono-num text-xl font-bold text-slate-950">SHA-256</p>
                <p className="mt-1 text-xs font-medium text-slate-600">Verified handoff proof</p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="rounded-2xl border border-[#BFDBFE] bg-white p-6 shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#2563EB]">
                    Coordination Preview
                  </span>
                  <h2 className="mt-1 text-lg font-bold text-slate-950">
                    Vegetable pulao &amp; dal makhani trays
                  </h2>
                </div>
                <ExpiryBadge expiresAt={PREVIEW_EXPIRY_ISO} />
              </div>

              <div className="mt-4 space-y-4">
                <QuantityDisplay quantity={18.5} unit="kg" estimatedMeals={45} />

                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                  <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium">
                    <MapPin className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
                    <span>Central Zone (exact address unlocked on reserve)</span>
                  </span>
                  <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium">
                    Hot-held (60°C+)
                  </span>
                </div>

                <AllergenChips allergens={['dairy']} allergensNoneConfirmed={false} />

                <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] p-3.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1E40AF]">
                    <span>Advisory Match Score</span>
                    <span className="font-mono-num">84% fit</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white">
                    <div className="h-full w-[84%] rounded-full bg-[#2563EB]" />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                    <span>Distance: 2.8 km</span>
                    <span>Travel est.: 9 min</span>
                    <span>Capacity: 100%</span>
                  </div>
                </div>

                <SafetyDisclaimerBanner compact />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="border-t border-[#BFDBFE] bg-white py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
              Three-Party Handoff
            </p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
              Donor to NGO to Volunteer without phone-tree chaos
            </h2>
          </div>

          <div className="mt-10 grid gap-6 md:grid-cols-3">
            <article className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-6 transition-shadow duration-200 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#2563EB] text-white">
                <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-slate-950">1. Donor posts &amp; declares</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                Kitchens log weight or container count, storage condition, allergen checkboxes, and
                exact pickup windows. Donor addresses stay redacted until claimed.
              </p>
            </article>

            <article className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-6 transition-shadow duration-200 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#2563EB] text-white">
                <Building2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-slate-950">2. NGO reserves atomically</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                Coordinators inspect urgency badges, review transparent advisory match weights,
                claim surplus once without double-booking, and assign an available volunteer.
              </p>
            </article>

            <article className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-6 transition-shadow duration-200 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EA580C] text-black">
                <Truck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-slate-950">3. Volunteer delivers with proof</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                Mobile stepper guides pickup arrival, collection inspection, camera handoff proof,
                and confirmed delivery before donors close the loop.
              </p>
            </article>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-6 py-4">
            <div className="flex items-center gap-2.5 text-sm font-medium text-slate-800">
              <ShieldCheck className="h-5 w-5 text-[#2563EB]" aria-hidden="true" />
              <span>
                Coordination platform only — physical food-safety inspection stays with donor and
                recipient teams.
              </span>
            </div>
            <Link
              to="/register"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-2 border-[#2563EB] px-4 py-2 text-sm font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>Register an Organisation</span>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
