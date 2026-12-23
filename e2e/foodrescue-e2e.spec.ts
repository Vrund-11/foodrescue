import { test, expect, type Browser, type Page } from '@playwright/test';

const RUN_FULL_E2E = process.env.E2E_FULL === '1';
const DEMO_PW = process.env.SEED_DEMO_PASSWORD ?? 'RescueDev123!';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

async function signInAs(page: Page, email: string) {
  await page.goto('/login');
  await page.fill('#login-email', email);
  await page.fill('#login-password', DEMO_PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

async function createRolePage(
  browser: Browser,
  viewport: { width: number; height: number } = { width: 1280, height: 800 },
) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });
  return { ctx, page, pageErrors, serverErrors };
}

test.describe('FoodRescue Live Full-Stack E2E Workflow', () => {
  test.skip(!RUN_FULL_E2E, 'Requires live API, Worker, Postgres, Redis, and MinIO (E2E_FULL=1)');

  test('donor post & publish -> dual-org reserve (409 on 2nd) & assign -> volunteer 375px proof & deliver -> donor close & impact', async ({
    browser,
  }) => {
    const uniqueTitle = `E2E Veg Pulao Trays ${Date.now()}`;
    let listingPath = '';

    // 1. Donor posts and publishes listing with mandatory safety declaration + photo
    const donor = await createRolePage(browser);
    try {
      await signInAs(donor.page, 'donor@harvestbistro.example');
      await donor.page.goto('/listings/new');
      await donor.page.fill('#listing-title', uniqueTitle);
      await donor.page.fill('#listing-qty', '15');
      await donor.page.fill('#listing-meals', '35');
      await donor.page.setInputFiles('input[type="file"]', {
        name: 'trays.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await donor.page.getByLabel(/No known listed allergens/i).check();
      await donor.page.fill('#exact-address', '100 Feet Road, Gate 2 Dock, Indiranagar');
      await donor.page.getByLabel(/does not assure food safety/i).check();
      await donor.page.getByRole('button', { name: 'Publish Listing' }).click();

      await donor.page.waitForURL(/\/listings\/[0-9a-f-]+$/);
      listingPath = new URL(donor.page.url()).pathname;
      await expect(donor.page.getByRole('heading', { name: uniqueTitle })).toBeVisible();
      await expect(donor.page.getByText(/Status: Published/i)).toBeVisible();
      expect(donor.pageErrors).toEqual([]);
      expect(donor.serverErrors).toEqual([]);
    } finally {
      await donor.ctx.close();
    }

    // 2. Dual-org contention: NGO & Community Kitchen both load published listing (redacted);
    //    NGO reserves first, Kitchen receives 409 conflict when trying to reserve second; NGO assigns volunteer.
    const ngo = await createRolePage(browser);
    const kitchen = await createRolePage(browser);
    try {
      await Promise.all([
        signInAs(ngo.page, 'coordinator@hopekitchen.example'),
        signInAs(kitchen.page, 'kitchen@southpantry.example'),
      ]);

      await Promise.all([ngo.page.goto(listingPath), kitchen.page.goto(listingPath)]);
      await expect(ngo.page.getByRole('heading', { name: uniqueTitle })).toBeVisible();
      await expect(ngo.page.getByText(/redacted until/i)).toBeVisible();
      await expect(kitchen.page.getByRole('button', { name: 'Reserve Listing' })).toBeVisible();

      // Winner: HopeKitchen NGO reserves first
      await ngo.page.getByLabel(/does not assure food safety/i).check();
      await ngo.page.getByRole('button', { name: 'Reserve Listing' }).click();
      await expect(ngo.page.getByText(/Status: Reserved/i)).toBeVisible();
      await expect(ngo.page.getByText('100 Feet Road, Gate 2 Dock, Indiranagar').first()).toBeVisible();

      // Contender: South Pantry clicks Reserve on stale published view -> 409 error alert, zero 5xx
      await kitchen.page.getByLabel(/does not assure food safety/i).check();
      await kitchen.page.getByRole('button', { name: 'Reserve Listing' }).click();
      await expect(kitchen.page.getByRole('alert').first()).toBeVisible();
      expect(kitchen.pageErrors).toEqual([]);
      expect(kitchen.serverErrors).toEqual([]);

      // NGO assigns seeded volunteer
      await ngo.page.getByRole('button', { name: 'Assign Volunteer' }).click();
      await ngo.page.selectOption('#vol-select', '22222222-2222-4222-8222-222222222203');
      await ngo.page.getByRole('button', { name: 'Assign Task' }).click();
      await expect(ngo.page.getByText(/Status: Pickup Assigned/i)).toBeVisible();
      expect(ngo.pageErrors).toEqual([]);
      expect(ngo.serverErrors).toEqual([]);
    } finally {
      await kitchen.ctx.close();
      await ngo.ctx.close();
    }

    // 3. Volunteer executes mobile (375x812) stepper + real MinIO PNG upload + confirm + deliver
    const volunteer = await createRolePage(browser, { width: 375, height: 812 });
    try {
      await signInAs(volunteer.page, 'volunteer@hopekitchen.example');
      await expect(volunteer.page.getByRole('heading', { name: 'Pickup Queue' })).toBeVisible();
      const targetCard = volunteer.page.locator('article').filter({ hasText: uniqueTitle });
      await expect(targetCard).toBeVisible();
      await targetCard.getByRole('link', { name: /Open Stepper/i }).click();

      await volunteer.page.waitForURL(/\/pickups\/[0-9a-f-]+$/);
      await volunteer.page.getByRole('button', { name: 'Accept Pickup' }).click();
      await volunteer.page.getByRole('button', { name: "I've Arrived at Pickup" }).click();
      await volunteer.page.getByRole('button', { name: 'Inspect & Mark Collected' }).click();

      await volunteer.page.setInputFiles('input[type="file"]', {
        name: 'handoff-proof.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await volunteer.page.getByRole('button', { name: 'Upload & Confirm Proof' }).click();
      await expect(volunteer.page.getByText(/Proof confirmed and checksum verified/i)).toBeVisible();
      await volunteer.page.getByRole('button', { name: 'Mark Delivered' }).click();
      await expect(volunteer.page.getByText('Delivered', { exact: true }).first()).toBeVisible();
      expect(volunteer.pageErrors).toEqual([]);
      expect(volunteer.serverErrors).toEqual([]);
    } finally {
      await volunteer.ctx.close();
    }

    // 4. Donor closes delivered listing and checks Impact telemetry
    const donorClose = await createRolePage(browser);
    try {
      await signInAs(donorClose.page, 'donor@harvestbistro.example');
      await donorClose.page.goto(listingPath);
      await expect(donorClose.page.getByText(/Status: Delivered/i)).toBeVisible();
      await donorClose.page.getByRole('button', { name: 'Confirm Closure' }).click();
      await expect(donorClose.page.getByText(/Status: Closed/i)).toBeVisible();

      await donorClose.page.goto('/impact');
      await expect(donorClose.page.getByRole('heading', { name: /Impact/i })).toBeVisible();
      await expect(donorClose.page.getByText(/kg/i).first()).toBeVisible();
      expect(donorClose.pageErrors).toEqual([]);
      expect(donorClose.serverErrors).toEqual([]);
    } finally {
      await donorClose.ctx.close();
    }
  });
});
