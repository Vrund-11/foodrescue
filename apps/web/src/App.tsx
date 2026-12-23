import type { MembershipRole } from '@foodrescue/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell.js';
import { AuthProvider, defaultRouteForRole, useAuth } from './lib/auth.js';
import { SseProvider } from './lib/sse.js';

const LandingPage = lazy(() => import('./pages/LandingPage.js'));
const LoginPage = lazy(() => import('./pages/LoginPage.js'));
const RegisterPage = lazy(() => import('./pages/RegisterPage.js'));
const AcceptInvitePage = lazy(() => import('./pages/AcceptInvitePage.js'));
const ProfilePage = lazy(() => import('./pages/ProfilePage.js'));
const ListingsPage = lazy(() => import('./pages/ListingsPage.js'));
const CreateListingPage = lazy(() => import('./pages/CreateListingPage.js'));
const ListingDetailPage = lazy(() => import('./pages/ListingDetailPage.js'));
const PickupsPage = lazy(() => import('./pages/PickupsPage.js'));
const PickupDetailPage = lazy(() => import('./pages/PickupDetailPage.js'));
const AvailabilityPage = lazy(() => import('./pages/AvailabilityPage.js'));
const CapacityPage = lazy(() => import('./pages/CapacityPage.js'));
const ZonesPage = lazy(() => import('./pages/ZonesPage.js'));
const ImpactPage = lazy(() => import('./pages/ImpactPage.js'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage.js'));
const AdminPage = lazy(() => import('./pages/AdminPage.js'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function PageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading page">
      <div className="h-10 w-64 animate-pulse rounded-lg bg-slate-200" />
      <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
    </div>
  );
}

function RequireAuth({
  children,
  roles,
}: {
  children: ReactNode;
  roles?: MembershipRole[];
}) {
  const { session, isLoading } = useAuth();

  if (isLoading) {
    return <PageSkeleton />;
  }

  if (!session) {
    return <Navigate to="/login" replace />;
  }

  if (roles && !roles.includes(session.activeRole)) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-8 text-center">
        <h1 className="text-lg font-bold text-slate-950">Access restricted for active role</h1>
        <p className="mt-2 text-sm text-slate-600">
          Your current active role does not have permission to open this workspace.
        </p>
        <Link
          to={defaultRouteForRole(session.activeRole)}
          className="mt-4 inline-flex min-h-[44px] items-center rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white"
        >
          Go to default workspace
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />

        <Route
          path="/profile"
          element={
            <RequireAuth>
              <ProfilePage />
            </RequireAuth>
          }
        />

        <Route
          path="/listings"
          element={
            <RequireAuth>
              <ListingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/recipient/reservations"
          element={
            <RequireAuth roles={['ngo_coordinator', 'community_kitchen', 'org_admin']}>
              <ListingsPage initialTab="claimed" />
            </RequireAuth>
          }
        />
        <Route
          path="/listings/new"
          element={
            <RequireAuth roles={['donor', 'org_admin', 'platform_admin']}>
              <CreateListingPage />
            </RequireAuth>
          }
        />
        <Route
          path="/listings/:id"
          element={
            <RequireAuth>
              <ListingDetailPage />
            </RequireAuth>
          }
        />

        <Route
          path="/pickups"
          element={
            <RequireAuth
              roles={['volunteer', 'ngo_coordinator', 'community_kitchen', 'org_admin', 'donor', 'platform_admin']}
            >
              <PickupsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/pickups/:taskId"
          element={
            <RequireAuth
              roles={['volunteer', 'ngo_coordinator', 'community_kitchen', 'org_admin', 'donor', 'platform_admin']}
            >
              <PickupDetailPage />
            </RequireAuth>
          }
        />

        <Route
          path="/availability"
          element={
            <RequireAuth roles={['volunteer', 'org_admin']}>
              <AvailabilityPage />
            </RequireAuth>
          }
        />
        <Route
          path="/capacity"
          element={
            <RequireAuth roles={['ngo_coordinator', 'community_kitchen', 'org_admin']}>
              <CapacityPage />
            </RequireAuth>
          }
        />
        <Route
          path="/zones"
          element={
            <RequireAuth roles={['org_admin', 'platform_admin']}>
              <ZonesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/org/settings"
          element={
            <RequireAuth roles={['org_admin', 'platform_admin']}>
              <ZonesPage initialSection="settings" />
            </RequireAuth>
          }
        />
        <Route
          path="/org/members"
          element={
            <RequireAuth roles={['org_admin', 'platform_admin']}>
              <ZonesPage initialSection="members" />
            </RequireAuth>
          }
        />
        <Route
          path="/org/audit"
          element={
            <RequireAuth roles={['org_admin', 'platform_admin']}>
              <ZonesPage initialSection="audit" />
            </RequireAuth>
          }
        />
        <Route
          path="/impact"
          element={
            <RequireAuth>
              <ImpactPage />
            </RequireAuth>
          }
        />
        <Route
          path="/notifications"
          element={
            <RequireAuth>
              <NotificationsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/admin"
          element={
            <RequireAuth roles={['platform_admin']}>
              <AdminPage />
            </RequireAuth>
          }
        />
        <Route
          path="/admin/*"
          element={
            <RequireAuth roles={['platform_admin']}>
              <AdminPage />
            </RequireAuth>
          }
        />

        {/* Spec path aliases */}
        <Route path="/discover" element={<Navigate to="/listings" replace />} />
        <Route path="/donor/listings" element={<Navigate to="/listings" replace />} />
        <Route path="/donor/listings/new" element={<Navigate to="/listings/new" replace />} />
        <Route path="/volunteer/tasks" element={<Navigate to="/pickups" replace />} />
        <Route path="/volunteer/availability" element={<Navigate to="/availability" replace />} />
        <Route path="/org/zones" element={<Navigate to="/zones" replace />} />
        <Route path="/admin/dashboard" element={<Navigate to="/admin" replace />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <SseProvider>
            <AppShell>
              <AppRoutes />
            </AppShell>
          </SseProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
