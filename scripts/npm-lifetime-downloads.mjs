import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PACKAGES = Object.freeze(['toolip', 'launchstack-cli', 'zivora-agentkit']);
const DAY = 86_400_000;
const iso = value => new Date(value).toISOString().slice(0, 10);
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date: ' + value);
  const parsed = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed) || iso(parsed) !== value) throw new Error('Invalid date: ' + value);
  return parsed;
}
export function dateWindows(start, end) {
  const last = day(end);
  const windows = [];
  for (let cursor = day(start); cursor <= last; cursor += 365 * DAY) {
    windows.push([iso(cursor), iso(Math.min(last, cursor + 364 * DAY))]);
  }
  return windows;
}
async function getJson(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('npm HTTP ' + res.status + ' for ' + url);
      return await res.json();
    } catch (err) {
      if (attempt === 2) throw err;
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}
export async function collectLifetimeDownloads(request = getJson) {
  const latest = await request('https://api.npmjs.org/downloads/point/last-day');
  const asOf = latest.end;
  day(asOf);
  const packages = {};
  let since = null;
  for (const name of PACKAGES) {
    const encoded = encodeURIComponent(name);
    const meta = await request('https://registry.npmjs.org/' + encoded);
    if (meta.name !== name || typeof meta.time?.created !== 'string') throw new Error('Missing registry creation date for ' + name);
    const created = iso(meta.time.created);
    // The registry's creation timestamp records the original package publication.
    if (since === null || created < since) since = created;
    if (created < '2015-01-10') throw new Error('npm lifetime data unavailable before 2015-01-10');
    let subtotal = 0;
    for (const [start, end] of dateWindows(created, asOf)) {
      const result = await request('https://api.npmjs.org/downloads/point/' + start + ':' + end + '/' + encoded);
      if (result.package !== name || result.start !== start || result.end !== end ||
          !Number.isSafeInteger(result.downloads) || result.downloads < 0) {
        throw new Error('Invalid npm count for ' + name + ' ' + start + ':' + end);
      }
      subtotal += result.downloads;
      if (!Number.isSafeInteger(subtotal)) throw new Error('Download count overflow');
    }
    packages[name] = subtotal;
  }
  const total = Object.values(packages).reduce((sum, n) => sum + n, 0);
  if (!Number.isSafeInteger(total)) throw new Error('Download count overflow');
  if (since === null || since > asOf) throw new Error('Invalid lifetime reporting range');
  return { total, since, asOf, packages };
}
export function updateReadme(readme, { total, since, asOf }) {
  if (day(since) > day(asOf)) throw new Error('Invalid lifetime reporting range');
  const sinceLabel = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(day(since));
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Invalid total');
  const pattern = /<!-- npm-lifetime-downloads:start -->[\s\S]*?<!-- npm-lifetime-downloads:end -->/g;
  if ([...readme.matchAll(pattern)].length !== 1) throw new Error('Expected exactly one npm lifetime managed block');
  const value = new Intl.NumberFormat('en-US').format(total);
  const badge = 'https://img.shields.io/badge/Total%20npm%20downloads-' + encodeURIComponent(value) + '-CB3837?style=for-the-badge&logo=npm&logoColor=white&labelColor=24292f';
  return readme.replace(pattern, '<!-- npm-lifetime-downloads:start -->\n<p><a href="https://github.com/wbizmo/wbizmo/actions/workflows/npm-lifetime-downloads.yml"><img src="' + badge + '" alt="Total downloads across all my npm packages: ' + value + '" /></a><br><sub>All my npm packages since ' + sinceLabel + ' (first npm publication) · Toolip, LaunchStack CLI and AgentKit.<br>Automatically refreshed daily from npm · data through ' + asOf + ' (UTC).</sub></p>\n<!-- npm-lifetime-downloads:end -->');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const model = await collectLifetimeDownloads();
  const readme = await readFile('README.md', 'utf8');
  const updated = updateReadme(readme, model);
  if (updated !== readme) await writeFile('README.md', updated);
  console.log(JSON.stringify(model));
}
