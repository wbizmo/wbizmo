import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubGraphQLClient } from '../scripts/profile-stats-core.mjs';

function fixture(responses, options = {}) {
  const delays = [];
  let calls = 0;
  const client = createGitHubGraphQLClient({
    token: 'test-token', userAgent: 'test-profile-stats',
    fetchImpl: async () => {
      const result = responses[calls++];
      if (result instanceof Error) throw result;
      return result;
    },
    sleep: async (ms) => { delays.push(ms); },
    ...options,
  });
  return { client, delays, calls: () => calls };
}
const ok = () => new Response(JSON.stringify({ data: { viewer: { login: 'wbizmo' } } }), { status: 200 });
const query = 'query AuthenticatedViewer { viewer { login } }';

test('recovers from the observed HTTP 502 without restarting generation', async () => {
  const f = fixture([new Response('', { status: 502 }), ok()]);
  assert.deepEqual(await f.client(query), { viewer: { login: 'wbizmo' } });
  assert.equal(f.calls(), 2);
  assert.deepEqual(f.delays, [2000]);
});

test('retries network errors and honors a bounded Retry-After', async () => {
  const f = fixture([new TypeError('fetch failed'), new Response('', { status: 429, headers: { 'Retry-After': '5' } }), ok()]);
  await f.client(query);
  assert.deepEqual(f.delays, [2000, 5000]);
});

test('persistent gateway errors fail after a bounded number of attempts', async () => {
  const f = fixture(Array.from({ length: 4 }, () => new Response('', { status: 502 })));
  await assert.rejects(f.client(query), /HTTP 502/);
  assert.equal(f.calls(), 4);
  assert.deepEqual(f.delays, [2000, 4000, 8000]);
});

test('authentication and GraphQL errors are not retried or published as partial data', async () => {
  const unauthorized = fixture([new Response('', { status: 401 })]);
  await assert.rejects(unauthorized.client(query), /HTTP 401/);
  assert.equal(unauthorized.calls(), 1);
  const partial = fixture([new Response(JSON.stringify({ data: { viewer: null }, errors: [{ message: 'denied' }] }), { status: 200 })]);
  await assert.rejects(partial.client(query), /GraphQL request failed/);
  assert.equal(partial.calls(), 1);
});

test('does not retry before a server-directed wait beyond the retry budget', async () => {
  const f = fixture([new Response('', { status: 429, headers: { 'Retry-After': '3600' } })]);
  await assert.rejects(f.client(query), /HTTP 429/);
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.delays, []);
});
