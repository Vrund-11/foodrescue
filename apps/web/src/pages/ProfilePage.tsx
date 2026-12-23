import { useQuery } from '@tanstack/react-query';
import { Building2, LogOut, ShieldCheck, User } from 'lucide-react';
import { SafetyDisclaimerBanner } from '../components/SafetyDisclaimerBanner.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatRole } from '../lib/format.js';

export default function ProfilePage() {
  const { session, activeMembership, switchOrg, logout } = useAuth();
  const metaQuery = useQuery({
    queryKey: ['meta'],
    queryFn: () => api.meta(),
  });

  if (!session) return null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
          <User className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
          <span>Account &amp; Organisation Switcher</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage your active organisation role and session security.
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-950">{session.user.fullName}</h2>
        <p className="text-sm text-slate-700">{session.user.email}</p>
        {session.user.phone ? (
          <p className="text-xs text-slate-500">{session.user.phone}</p>
        ) : null}
        {activeMembership ? (
          <p className="inline-flex items-center gap-1.5 rounded-lg bg-[#EFF6FF] px-3 py-1.5 text-xs font-bold text-[#1E40AF]">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>
              Active: {activeMembership.organisationName} ({formatRole(session.activeRole)})
            </span>
          </p>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
          <Building2 className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
          <span>Memberships ({session.memberships.length})</span>
        </h2>
        <ul className="space-y-2">
          {session.memberships.map((m) => {
            const isCurrent =
              m.organisationId === session.activeOrganisationId && m.role === session.activeRole;
            return (
              <li
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-semibold text-slate-900">{m.organisationName}</p>
                  <p className="text-xs text-slate-600">
                    {formatRole(m.role)} · {m.organisationType}
                  </p>
                </div>
                {isCurrent ? (
                  <span className="rounded bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
                    Active
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void switchOrg(m.organisationId, { membershipId: m.id, role: m.role })
                    }
                    className="min-h-[38px] rounded-lg border border-[#2563EB] px-3 py-1.5 text-xs font-bold text-[#2563EB] hover:bg-[#EFF6FF]"
                  >
                    Switch Role
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <SafetyDisclaimerBanner />

      {metaQuery.data ? (
        <p className="text-xs text-slate-500">
          API v{metaQuery.data.version} · Matching formula {metaQuery.data.formulaVersion} · Proof
          required: {metaQuery.data.requireDeliveryProof ? 'Yes' : 'Optional'}
        </p>
      ) : null}

      <button
        type="button"
        onClick={() => void logout()}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
      >
        <LogOut className="h-4 w-4" aria-hidden="true" />
        <span>Sign out</span>
      </button>
    </div>
  );
}
