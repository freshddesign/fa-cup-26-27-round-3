// Downloads the driving route (away stadium to match stadium) for every tie that has none yet.
// One request per tie, about one per second, stored in data/routes.json. Never fails the publish run.
import { readFile, writeFile } from 'node:fs/promises';

const BASE = process.env.ROUTE_BASE || 'https://router.project-osrm.org';
const file = (p) => new URL(`../data/${p}`, import.meta.url);
const data = JSON.parse(await readFile(file('fa-cup-r3.json'), 'utf8'));
let routes = {}; try { routes = JSON.parse(await readFile(file('routes.json'), 'utf8')); } catch { /* start empty */ }

const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 111000 * Math.cos(a[0] * Math.PI / 180));
// Keeps the line exact near the two stadiums and lighter on the long stretch between them.
function simplify(pts) {
  const A = pts[0], B = pts.at(-1), keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop(), a = pts[i], b = pts[j], k = Math.cos(a[0] * Math.PI / 180);
    const dx = (b[1] - a[1]) * k, dy = b[0] - a[0], len = dx * dx + dy * dy; let best = 0, at = -1;
    for (let n = i + 1; n < j; n++) {
      const px = (pts[n][1] - a[1]) * k, py = pts[n][0] - a[0], t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const off = Math.hypot(px - t * dx, py - t * dy) * 111000 / (Math.min(metres(pts[n], A), metres(pts[n], B)) < 3000 ? 4 : 80);
      if (off > best) { best = off; at = n; }
    }
    if (best > 1) { keep[at] = 1; stack.push([i, at], [at, j]); }
  }
  return pts.filter((_, n) => keep[n]);
}
function encode(pts) {
  let out = '', la = 0, lo = 0;
  const put = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const [a, b] of pts) { const x = Math.round(a * 1e5), y = Math.round(b * 1e5); put(x - la); put(y - lo); la = x; lo = y; }
  return out;
}

let added = 0; const failed = [];
for (const m of data.matches.filter((x) => !routes[x.id])) {
  const a = data.teams[m.away], h = data.teams[m.home];
  try {
    const res = await fetch(`${BASE}/route/v1/driving/${a.lng},${a.lat};${h.lng},${h.lat}?overview=full&geometries=geojson`,
      { headers: { 'User-Agent': 'sportmapz.com FA Cup map (one-time route download)' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const line = (await res.json()).routes?.[0]?.geometry?.coordinates; if (!line?.length) throw new Error('empty route');
    routes[m.id] = encode(simplify(line.map(([x, y]) => [y, x]))); added++;
  } catch (e) { failed.push(`${m.id} (${e.message})`); if (failed.length >= 4 && !added) break; }
  await new Promise((r) => setTimeout(r, Number(process.env.WAIT ?? 1200)));
}
if (added) await writeFile(file('routes.json'), JSON.stringify(routes, null, 1) + '\n');
console.log(`${added} road lines added.`);
if (failed.length) console.log(`::warning::Road lines missing, they will be tried again on the next run: ${failed.join(', ')}`);
