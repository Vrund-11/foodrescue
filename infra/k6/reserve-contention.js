import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const DEMO_PW = __ENV.SEED_DEMO_PASSWORD || 'RescueDev123!';

export const options = {
  vus: 20,
  iterations: 20,
  thresholds: {
    http_req_duration: ['p(95)<500'],
    checks: ['rate==1'],
  },
};

export function setup() {
  const donorLogin = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: 'donor@harvestbistro.example', password: DEMO_PW }),
    { headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' } },
  );
  check(donorLogin, { 'donor login ok': (r) => r.status === 200 });
  const donorCookie = http.cookieJar().cookiesForURL(`${BASE_URL}/api/v1/listings`).fr_access?.[0] ?? '';

  const now = Date.now();
  const createRes = http.post(
    `${BASE_URL}/api/v1/listings`,
    JSON.stringify({
      title: `k6 Contention Batch ${now}`,
      category: 'cooked_meals',
      quantity: 12,
      unit: 'kg',
      estimatedMeals: 30,
      storageCondition: 'hot_held',
      preparedAt: new Date(now - 3600_000).toISOString(),
      expiresAt: new Date(now + 6 * 3600_000).toISOString(),
      pickupStartAt: new Date(now - 600_000).toISOString(),
      pickupEndAt: new Date(now + 4 * 3600_000).toISOString(),
      allergens: [],
      allergensNoneConfirmed: true,
      declarationAccepted: true,
      latitude: 12.9784,
      longitude: 77.6408,
      coarseAreaLabel: 'Indiranagar',
      exactAddress: 'Dock 9, 100ft Rd',
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5173',
        Cookie: `fr_access=${donorCookie}`,
        'Idempotency-Key': `k6-create-${now}`,
      },
    },
  );
  const listingId = createRes.json('id');
  http.post(
    `${BASE_URL}/api/v1/listings/${listingId}/publish`,
    JSON.stringify({ declarationAccepted: true }),
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5173',
        Cookie: `fr_access=${donorCookie}`,
        'Idempotency-Key': `k6-pub-${now}`,
      },
    },
  );

  const ngoLogin = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: 'coordinator@hopekitchen.example', password: DEMO_PW }),
    { headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' } },
  );
  check(ngoLogin, { 'ngo login ok': (r) => r.status === 200 });
  const ngoCookie = http.cookieJar().cookiesForURL(`${BASE_URL}/api/v1/listings`).fr_access?.[0] ?? '';

  return { listingId, ngoCookieHeader: `fr_access=${ngoCookie}` };
}

export default function (data) {
  if (!data.listingId) return;
  const res = http.post(
    `${BASE_URL}/api/v1/listings/${data.listingId}/reserve`,
    JSON.stringify({ notes: 'k6 contention reserve' }),
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5173',
        Cookie: data.ngoCookieHeader,
        'Idempotency-Key': `k6-res-${__VU}-${Date.now()}`,
      },
    },
  );
  check(res, {
    'expected 201 or 409 (zero 5xx)': (r) => r.status === 201 || r.status === 409,
  });
}
