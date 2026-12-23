import { ChevronDown, ChevronUp, KeyRound, Lock, Mail, UserCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { defaultRouteForRole, useAuth } from '../lib/auth.js';

interface DemoAccount {
  label: string;
  role: string;
  org: string;
  email: string;
  password: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    label: 'Donor',
    role: 'donor',
    org: 'Harvest Bistro (Indiranagar)',
    email: 'donor@harvestbistro.example',
    password: 'RescueDev123!',
  },
  {
    label: 'NGO Coordinator',
    role: 'ngo_coordinator',
    org: 'HopeKitchen NGO',
    email: 'coordinator@hopekitchen.example',
    password: 'RescueDev123!',
  },
  {
    label: 'Volunteer',
    role: 'volunteer',
    org: 'HopeKitchen NGO',
    email: 'volunteer@hopekitchen.example',
    password: 'RescueDev123!',
  },
  {
    label: 'Community Kitchen',
    role: 'community_kitchen',
    org: 'South Pantry Community Kitchen',
    email: 'kitchen@southpantry.example',
    password: 'RescueDev123!',
  },
  {
    label: 'Organisation Admin',
    role: 'org_admin',
    org: 'HopeKitchen NGO',
    email: 'orgadmin@hopekitchen.example',
    password: 'RescueDev123!',
  },
  {
    label: 'Platform Admin',
    role: 'platform_admin',
    org: 'FoodRescue Platform',
    email: 'platform@foodrescue.example',
    password: 'RescueDev123!',
  },
];

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [demoOpen, setDemoOpen] = useState(import.meta.env.DEV);

  const performLogin = async (targetEmail: string, targetPassword: string) => {
    setError(null);
    setSubmitting(true);
    try {
      const auth = await login(targetEmail.trim(), targetPassword);
      navigate(defaultRouteForRole(auth.activeRole), { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await performLogin(email, password);
  };

  return (
    <div className="mx-auto grid max-w-5xl gap-8 py-6 lg:grid-cols-12">
      <div className="flex flex-col justify-between rounded-2xl border border-[#BFDBFE] bg-[#EFF6FF] p-8 lg:col-span-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
            FoodRescue Operations
          </p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950">
            Sign in to coordinate pickups
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">
            Access live surplus feeds, atomic NGO reservations, volunteer mobile routing, and
            unit-accurate impact telemetry.
          </p>
        </div>

        <div className="mt-8">
          <SafetyDisclaimerBanner />
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm lg:col-span-7">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
          <h2 className="text-xl font-bold text-slate-950">Account Credentials</h2>

          {error ? <ApiErrorBanner error={error} /> : null}

          <div>
            <label htmlFor="login-email" className="block text-sm font-semibold text-slate-800">
              Email address
            </label>
            <div className="relative mt-1.5">
              <Mail
                className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="coordinator@hopekitchen.example"
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-semibold text-slate-800">
              Password
            </label>
            <div className="relative mt-1.5">
              <Lock
                className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 focus:border-[#2563EB] focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-5 py-3 text-sm font-bold text-black transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <UserCheck className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
          </button>

          <p className="text-center text-sm text-slate-600">
            New organisation?{' '}
            <Link to="/register" className="font-semibold text-[#2563EB] hover:underline">
              Register donor, NGO, or kitchen
            </Link>
          </p>
        </form>

        {import.meta.env.DEV ? (
          <div className="mt-8 border-t border-slate-200 pt-6">
            <button
              type="button"
              onClick={() => setDemoOpen((prev) => !prev)}
              aria-expanded={demoOpen}
              className="flex w-full items-center justify-between rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2.5 text-left text-xs font-bold uppercase tracking-wide text-[#1E40AF]"
            >
              <span className="inline-flex items-center gap-2">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>Local Demo Accounts (Dev Seed)</span>
              </span>
              {demoOpen ? (
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            {demoOpen ? (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((acct) => (
                  <button
                    key={acct.email}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setEmail(acct.email);
                      setPassword(acct.password);
                      void performLogin(acct.email, acct.password);
                    }}
                    className="flex flex-col items-start rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-left transition-colors hover:border-[#2563EB] hover:bg-[#EFF6FF]"
                  >
                    <span className="text-xs font-bold text-slate-900">{acct.label}</span>
                    <span className="text-[11px] text-slate-600">{acct.org}</span>
                    <span className="mt-1 font-mono text-[11px] text-[#2563EB]">{acct.email}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
