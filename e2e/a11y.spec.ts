import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

async function setupMockSession(
  page: Page,
  role: 'donor' | 'ngo_coordinator' | 'volunteer' | 'org_admin' | 'platform_admin',
) {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const userId = '22222222-2222-4222-8222-222222222202';
  const orgId = '11111111-1111-4111-8111-111111111102';
  const taskId = '66666666-6666-4666-8666-666666666601';

  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    if (path === '/events/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ping\n\n' });
    }
    if (path === '/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: userId, email: `${role}@hopekitchen.example`, fullName: 'A11y Tester', phone: null, status: 'active' },
          activeOrganisationId: orgId,
          activeRole: role,
          memberships: [
            {
              id: 'm1',
              organisationId: orgId,
              organisationName: 'HopeKitchen NGO',
              organisationType: role === 'donor' ? 'donor' : role === 'platform_admin' ? 'platform' : 'ngo',
              organisationStatus: 'active',
              role,
              status: 'active',
            },
          ],
        }),
      });
    }
    if (path === '/notifications' || path === '/listings' || path === '/volunteers/pickup-tasks' || path === '/volunteers/me/availability' || path.startsWith('/admin/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [], nextCursor: null, hasMore: false }) });
    }
    if (path === `/organisations/${orgId}`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: orgId, name: 'HopeKitchen NGO', type: 'ngo', status: 'active', strictCapacity: false, serviceRadiusKm: 12 }) });
    }
    if (path === `/organisations/${orgId}/zones` || path === `/organisations/${orgId}/capacity`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    }
    if (path === `/pickup-tasks/${taskId}`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          task: {
            id: taskId,
            listingId: '44444444-4444-4444-8444-444444444401',
            reservationId: '55555555-5555-4555-8555-555555555501',
            recipientOrganisationId: orgId,
            volunteerId: userId,
            status: 'collected',
            version: 3,
            pickupWindowStart: new Date().toISOString(),
            pickupWindowEnd: new Date(Date.now() + 3600_000).toISOString(),
            acceptDeadlineAt: new Date(Date.now() + 1800_000).toISOString(),
            assignedAt: new Date().toISOString(),
            failureReason: null,
            listing: { title: 'Surplus Rice Trays', latitude: 12.97, longitude: 77.64 },
          },
        }),
      });
    }
    if (path === `/pickup-tasks/${taskId}/proofs`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    }
    if (path === '/dashboard/donations') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ countsByStatus: {}, expiringSoonCount: 0, recentFailureCount: 0 }) });
    }
    if (path === '/dashboard/impact') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          range: { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString() },
          deliveredListings: 0,
          expiredListings: 0,
          failedPickups: 0,
          avgDeliveryMinutes: null,
          quantityRescuedByUnit: [],
          estimatedMeals: { donorProvidedTotal: 0, listingsWithEstimate: 0, listingsWithoutEstimate: 0, note: 'Separate.' },
          safetyDisclaimer: 'Coordination platform only.',
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function assertZeroCriticalOrSeriousA11y(page: Page, routePath: string) {
  await page.goto(routePath);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('h1, h2').first()).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .exclude('.leaflet-container')
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(
    bad,
    `WCAG violations on ${routePath}: ${JSON.stringify(bad.map((b) => ({ id: b.id, impact: b.impact, nodes: b.nodes.length })))}`,
  ).toEqual([]);
}

test.describe('FoodRescue WCAG 2.1 AA Accessibility Suite', () => {
  test('public routes pass axe with zero critical or serious violations', async ({ page }) => {
    await page.route('**/api/v1/auth/me', (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"code":"UNAUTHORIZED"}}' }),
    );
    for (const r of ['/', '/login', '/register']) {
      await assertZeroCriticalOrSeriousA11y(page, r);
    }
  });

  test('authenticated routes across roles pass axe with zero critical or serious violations', async ({ page }) => {
    await setupMockSession(page, 'ngo_coordinator');
    await assertZeroCriticalOrSeriousA11y(page, '/listings');
    await assertZeroCriticalOrSeriousA11y(page, '/impact');

    await setupMockSession(page, 'donor');
    await assertZeroCriticalOrSeriousA11y(page, '/listings/new');

    await setupMockSession(page, 'volunteer');
    await assertZeroCriticalOrSeriousA11y(page, '/pickups/66666666-6666-4666-8666-666666666601');
  });
});
