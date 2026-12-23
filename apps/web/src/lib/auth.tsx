import type { MembershipDto, MembershipRole } from '@foodrescue/contracts';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { SessionAuth } from '../types/api.js';
import { api, setActiveOrgHeader } from './api.js';

interface AuthContextValue {
  session: SessionAuth | null;
  isLoading: boolean;
  activeMembership: MembershipDto | null;
  login: (email: string, password: string) => Promise<SessionAuth>;
  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    organisationName: string;
    organisationType: 'donor' | 'ngo' | 'community_kitchen';
    addressLine?: string;
    baseLatitude?: number;
    baseLongitude?: number;
  }) => Promise<SessionAuth>;
  logout: () => Promise<void>;
  switchOrg: (
    organisationId: string,
    opts?: { membershipId?: string; role?: string },
  ) => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function defaultRouteForRole(role: MembershipRole | undefined): string {
  switch (role) {
    case 'donor':
      return '/listings';
    case 'volunteer':
      return '/pickups';
    case 'ngo_coordinator':
    case 'community_kitchen':
      return '/listings';
    case 'org_admin':
      return '/zones';
    case 'platform_admin':
      return '/admin';
    default:
      return '/listings';
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<SessionAuth | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const applySession = useCallback((next: SessionAuth | null) => {
    setSession(next);
    setActiveOrgHeader(next?.activeOrganisationId ?? null);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const me = await api.me();
      applySession(me);
    } catch {
      applySession(null);
    } finally {
      setIsLoading(false);
    }
  }, [applySession]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const auth = await api.login({ email, password });
      applySession(auth);
      await queryClient.invalidateQueries();
      return auth;
    },
    [applySession, queryClient],
  );

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      fullName: string;
      phone?: string;
      organisationName: string;
      organisationType: 'donor' | 'ngo' | 'community_kitchen';
      addressLine?: string;
      baseLatitude?: number;
      baseLongitude?: number;
    }) => {
      const auth = await api.register({ ...payload, timezone: 'Asia/Kolkata' });
      applySession(auth);
      await queryClient.invalidateQueries();
      return auth;
    },
    [applySession, queryClient],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      applySession(null);
      queryClient.clear();
    }
  }, [applySession, queryClient]);

  const switchOrg = useCallback(
    async (organisationId: string, opts?: { membershipId?: string; role?: string }) => {
      const next = await api.switchOrg(organisationId, opts);
      applySession(next);
      queryClient.clear();
    },
    [applySession, queryClient],
  );

  const activeMembership = useMemo(() => {
    if (!session) return null;
    return (
      session.memberships.find(
        (m) =>
          m.organisationId === session.activeOrganisationId &&
          m.role === session.activeRole,
      ) ??
      session.memberships.find((m) => m.organisationId === session.activeOrganisationId) ??
      session.memberships[0] ??
      null
    );
  }, [session]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      isLoading,
      activeMembership,
      login,
      register,
      logout,
      switchOrg,
      refreshSession,
    }),
    [session, isLoading, activeMembership, login, register, logout, switchOrg, refreshSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
