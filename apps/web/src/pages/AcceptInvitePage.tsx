import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { api } from '../lib/api.js';
import { defaultRouteForRole, useAuth } from '../lib/auth.js';

export default function AcceptInvitePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { session, refreshSession } = useAuth();

  const [membershipId, setMembershipId] = useState(searchParams.get('membershipId') ?? '');
  const [inviteToken, setInviteToken] = useState(searchParams.get('token') ?? '');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [accepted, setAccepted] = useState(false);

  const acceptMutation = useMutation({
    mutationFn: () =>
      api.acceptInvitation({
        membershipId: membershipId.trim(),
        inviteToken: inviteToken.trim(),
        ...(fullName.trim() ? { fullName: fullName.trim() } : {}),
        ...(password ? { password } : {}),
      }),
    onSuccess: async (auth) => {
      setAccepted(true);
      await refreshSession();
      navigate(defaultRouteForRole(auth.activeRole), { replace: true });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    acceptMutation.mutate();
  };

  return (
    <div className="mx-auto max-w-lg py-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2 text-[#2563EB]">
          <KeyRound className="h-5 w-5" aria-hidden="true" />
          <span className="text-xs font-bold uppercase tracking-wider">Team Invitation</span>
        </div>
        <h1 className="mt-2 text-2xl font-bold text-slate-950">Accept Organisation Invitation</h1>
        <p className="mt-1 text-sm text-slate-600">
          {session
            ? `Signed in as ${session.user.email}. Confirm your invite token to join this organisation.`
            : 'New team members: set a password (minimum 10 characters) to activate your account. Existing users should sign in first.'}
        </p>

        {accepted ? (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900"
          >
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            <span>Invitation accepted! Redirecting...</span>
          </div>
        ) : null}

        {acceptMutation.error ? (
          <div className="mt-4">
            <ApiErrorBanner error={acceptMutation.error} />
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="inv-membership-id" className="block text-xs font-semibold text-slate-700">
              Membership ID
            </label>
            <input
              id="inv-membership-id"
              type="text"
              required
              value={membershipId}
              onChange={(e) => setMembershipId(e.target.value)}
              placeholder="UUID from invitation link"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
            />
          </div>

          <div>
            <label htmlFor="inv-token" className="block text-xs font-semibold text-slate-700">
              Invite Token
            </label>
            <input
              id="inv-token"
              type="text"
              required
              minLength={32}
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              placeholder="Secret token from invitation email or admin"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
            />
          </div>

          {!session ? (
            <>
              <div>
                <label htmlFor="inv-fullname" className="block text-xs font-semibold text-slate-700">
                  Full name (optional for new accounts)
                </label>
                <input
                  id="inv-fullname"
                  type="text"
                  minLength={2}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="inv-password" className="block text-xs font-semibold text-slate-700">
                  Password (required for new accounts, min 10 chars)
                </label>
                <input
                  id="inv-password"
                  type="password"
                  minLength={10}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </>
          ) : null}

          <button
            type="submit"
            disabled={acceptMutation.isPending}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-4 py-2.5 text-sm font-bold text-black hover:opacity-90 disabled:opacity-60"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{acceptMutation.isPending ? 'Activating...' : 'Accept Invitation'}</span>
          </button>

          {!session ? (
            <p className="text-center text-xs text-slate-600">
              Already have a FoodRescue account?{' '}
              <Link to="/login" className="font-semibold text-[#2563EB] hover:underline">
                Sign in first
              </Link>
            </p>
          ) : null}
        </form>
      </div>
    </div>
  );
}
