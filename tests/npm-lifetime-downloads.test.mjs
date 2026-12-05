import test from 'node:test';
import assert from 'node:assert/strict';
import { PACKAGES, dateWindows, collectLifetimeDownloads, updateReadme } from '../scripts/npm-lifetime-downloads.mjs';

test('uses exactly the three published npm package names', () => {
  assert.deepEqual(PACKAGES, ['toolip', 'launchstack-cli', 'zivora-agentkit']);
});

test('splits inclusive dates into consecutive non-overlapping windows of at most 365 days', () => {
  assert.deepEqual(dateWindows('2023-01-01', '2024-01-02'), [
    ['2023-01-01', '2023-12-31'], ['2024-01-01', '2024-01-02'],
  ]);
  assert.deepEqual(dateWindows('2024-02-29', '2024-02-29'), [['2024-02-29', '2024-02-29']]);
  assert.deepEqual(dateWindows('2024-03-01', '2024-02-29'), []);
});

const fixture = ({ truncated = false, failed = false } = {}) => async url => {
  const path = new URL(url).pathname;
  if (path === '/downloads/point/last-day') return { start: '2026-12-04', end: '2026-12-04', downloads: 999 };
  if (path.startsWith('/downloads/point/')) {
    const [, , , period, name] = path.split('/');
    const [start, end] = period.split(':');
    if (failed && name === 'zivora-agentkit') throw new Error('network failed');
    return { start: truncated ? '2026-12-04' : start, end, package: name, downloads: name === 'toolip' ? 100 : name === 'launchstack-cli' ? 200 : 3 };
  }
  const name = path.slice(1);
  return { name, time: { created: name === 'toolip' ? '2025-01-01T00:00:00Z' : '2026-12-02T12:00:00Z' } };
};

test('sums every package and date window through the latest npm reporting day', async () => {
  assert.deepEqual(await collectLifetimeDownloads(fixture()), {
    total: 403, since: '2025-01-01', asOf: '2026-12-04', packages: { toolip: 200, 'launchstack-cli': 200, 'zivora-agentkit': 3 },
  });
});

test('rejects truncated responses or a failed package instead of publishing partial totals', async () => {
  await assert.rejects(collectLifetimeDownloads(fixture({ truncated: true })), /Invalid npm count/);
  await assert.rejects(collectLifetimeDownloads(fixture({ failed: true })), /network failed/);
});

test('updates only the managed README block and formats one lifetime total', () => {
  const before = 'before\n<!-- npm-lifetime-downloads:start -->\nold\n<!-- npm-lifetime-downloads:end -->\nafter';
  const after = updateReadme(before, { total: 123456, since: '2025-01-01', asOf: '2026-12-04' });
  assert.match(after, /Total downloads across all my npm packages: 123,456/);
  assert.match(after, /All my npm packages since January 1, 2025 \(first npm publication\)/);
  assert.match(after, /img\.shields\.io\/badge\/Total%20npm%20downloads-123%2C456-CB3837\?style=for-the-badge/);
  assert.match(after, /Automatically refreshed daily from npm/);
  assert.match(after, /actions\/workflows\/npm-lifetime-downloads\.yml/);
  assert.match(after, /2026-12-04/);
  assert.throws(() => updateReadme(before, { total: 1, since: '2027-01-01', asOf: '2026-12-04' }), /Invalid lifetime reporting range/);
  assert.ok(after.startsWith('before\n') && after.endsWith('\nafter'));
  assert.equal(updateReadme(after, { total: 123456, since: '2025-01-01', asOf: '2026-12-04' }), after);
  assert.throws(() => updateReadme('unmanaged', { total: 1, since: '2025-01-01', asOf: '2026-12-04' }), /managed block/);
});

test('chooses the earliest registry publication even when it belongs to a later-listed package', async () => {
  const request = fixture();
  const model = await collectLifetimeDownloads(async url => {
    const result = await request(url);
    if (url === 'https://registry.npmjs.org/launchstack-cli') result.time.created = '2024-12-31T23:59:59Z';
    return result;
  });
  assert.equal(model.since, '2024-12-31');
});
