/* global __ENV */
// =============================================================================
// k6 Smoke & Analytics Load Test — ProofChain (Render API + Atlas / Local)
// Usage (unauthenticated probes only):
//   k6 run -e BASE_URL=https://<your-render-api>.onrender.com k6/smoke.js
// Usage (full read + analytics smoke):
//   k6 run -e BASE_URL=https://<your-render-api>.onrender.com \
//          -e LOGIN_EMAIL=<admin-or-manager-email> \
//          -e LOGIN_PASSWORD='<password>' k6/smoke.js
// Internal scheduler tick note: Render Cron invokes POST /api/v1/internal/tick with header X-Internal-Secret
// =============================================================================

import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '10s', target: 5 },
    { duration: '20s', target: 10 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
  },
};

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
const LOGIN_EMAIL = __ENV.LOGIN_EMAIL || '';
const LOGIN_PASSWORD = __ENV.LOGIN_PASSWORD || '';

export function setup() {
  if (!LOGIN_EMAIL || !LOGIN_PASSWORD) {
    return { token: null };
  }

  const loginRes = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: LOGIN_EMAIL, password: LOGIN_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );

  check(loginRes, {
    'setup login status 200': (r) => r.status === 200,
  });

  if (loginRes.status !== 200) {
    return { token: null };
  }

  const parsed = loginRes.json();
  return { token: parsed?.token || null };
}

export default function (data) {
  const healthRes = http.get(`${BASE_URL}/healthz`);
  check(healthRes, {
    'healthz status is 200': (r) => r.status === 200,
  });

  const readyRes = http.get(`${BASE_URL}/readyz`);
  check(readyRes, {
    'readyz status is 200': (r) => r.status === 200,
  });

  const wellKnownRes = http.get(`${BASE_URL}/.well-known/proofchain-anchor-key`);
  check(wellKnownRes, {
    'anchor public key well-known status is 200': (r) => r.status === 200,
  });

  if (data?.token) {
    const authHeaders = {
      headers: { Authorization: `Bearer ${data.token}` },
    };

    const poRes = http.get(`${BASE_URL}/api/v1/purchase-orders?limit=20`, authHeaders);
    check(poRes, {
      'GET purchase-orders status 200': (r) => r.status === 200,
    });

    const overviewRes = http.get(`${BASE_URL}/api/v1/analytics/overview`, authHeaders);
    check(overviewRes, {
      'GET analytics/overview status 200': (r) => r.status === 200,
    });

    const suppliersRes = http.get(`${BASE_URL}/api/v1/analytics/suppliers`, authHeaders);
    check(suppliersRes, {
      'GET analytics/suppliers status 200': (r) => r.status === 200,
    });
  }

  sleep(1);
}
