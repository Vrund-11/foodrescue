import { Building2, Lock, Mail, MapPin, Phone, User, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { LeafletMap } from '../components/LeafletMap.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { defaultRouteForRole, useAuth } from '../lib/auth.js';

export default function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [organisationType, setOrganisationType] = useState<'donor' | 'ngo' | 'community_kitchen'>(
    'ngo',
  );
  const [organisationName, setOrganisationName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [setLocationPin, setSetLocationPin] = useState(false);
  const [baseLatitude, setBaseLatitude] = useState<number>(12.9716);
  const [baseLongitude, setBaseLongitude] = useState<number>(77.5946);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const auth = await register({
        organisationType,
        organisationName: organisationName.trim(),
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        password,
        addressLine: addressLine.trim() || undefined,
        ...(setLocationPin ? { baseLatitude, baseLongitude } : {}),
      });
      navigate(defaultRouteForRole(auth.activeRole), { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-5xl gap-8 py-6 lg:grid-cols-12">
      <div className="flex flex-col justify-between rounded-2xl border border-[#BFDBFE] bg-[#EFF6FF] p-8 lg:col-span-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
            Organisation Onboarding
          </p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950">
            Register your kitchen or rescue team
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">
            Donors publish surplus listings with mandatory allergen and storage disclosures. NGOs
            and community kitchens reserve surplus and dispatch volunteers.
          </p>
        </div>

        <div className="mt-8">
          <SafetyDisclaimerBanner />
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm lg:col-span-7">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <h2 className="text-xl font-bold text-slate-950">Organisation &amp; Account</h2>

          {error ? <ApiErrorBanner error={error} /> : null}

          <fieldset>
            <legend className="text-sm font-semibold text-slate-800">Organisation type</legend>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(
                [
                  { value: 'donor', label: 'Donor Kitchen' },
                  { value: 'ngo', label: 'NGO' },
                  { value: 'community_kitchen', label: 'Community Kitchen' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setOrganisationType(option.value)}
                  className={`min-h-[44px] rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                    organisationType === option.value
                      ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1E40AF]'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor="reg-org-name" className="block text-sm font-semibold text-slate-800">
              Organisation name
            </label>
            <div className="relative mt-1">
              <Building2
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="reg-org-name"
                type="text"
                required
                minLength={2}
                value={organisationName}
                onChange={(e) => setOrganisationName(e.target.value)}
                placeholder="e.g., Green Leaf Kitchen"
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="reg-full-name" className="block text-sm font-semibold text-slate-800">
                Your full name
              </label>
              <div className="relative mt-1">
                <User
                  className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="reg-full-name"
                  type="text"
                  required
                  minLength={2}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="reg-phone" className="block text-sm font-semibold text-slate-800">
                Pickup phone (optional)
              </label>
              <div className="relative mt-1">
                <Phone
                  className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="reg-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91-90000-00000"
                  className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-sm font-semibold text-slate-800">
              Email address
            </label>
            <div className="relative mt-1">
              <Mail
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="reg-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="reg-password" className="block text-sm font-semibold text-slate-800">
              Password (minimum 10 characters)
            </label>
            <div className="relative mt-1">
              <Lock
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="reg-password"
                type="password"
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="reg-address" className="text-sm font-semibold text-slate-800">
                Organisation address &amp; base location (optional)
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#1E40AF]">
                <input
                  type="checkbox"
                  checked={setLocationPin}
                  onChange={(e) => setSetLocationPin(e.target.checked)}
                  className="h-4 w-4 accent-[#2563EB]"
                />
                <span>Include map coordinates for matching</span>
              </label>
            </div>
            <div className="relative">
              <MapPin
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="reg-address"
                type="text"
                maxLength={300}
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
                placeholder="Street, neighborhood, city"
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm focus:border-[#2563EB] focus:outline-none"
              />
            </div>
            {setLocationPin ? (
              <div className="space-y-2">
                <LeafletMap
                  center={[baseLatitude, baseLongitude]}
                  zoom={12}
                  markers={[
                    {
                      id: 'org-base-pin',
                      lat: baseLatitude,
                      lng: baseLongitude,
                      label: organisationName.trim() || 'Organisation base',
                      accent: 'primary',
                    },
                  ]}
                  onPickLocation={(lat, lng) => {
                    setBaseLatitude(lat);
                    setBaseLongitude(lng);
                  }}
                  className="h-48"
                  ariaLabel="Pick organisation base coordinates on map"
                />
                <p className="font-mono-num text-xs text-slate-600">
                  Selected pin: {baseLatitude.toFixed(4)}, {baseLongitude.toFixed(4)}
                </p>
              </div>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-5 py-3 text-sm font-bold text-black hover:opacity-90 disabled:opacity-60"
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Creating account...' : 'Create Account'}</span>
          </button>

          <p className="text-center text-sm text-slate-600">
            Already registered?{' '}
            <Link to="/login" className="font-semibold text-[#2563EB] hover:underline">
              Sign in
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
