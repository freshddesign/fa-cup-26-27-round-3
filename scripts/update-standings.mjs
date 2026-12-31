// Refreshes data/standings.json from ESPN's public standings feed.
// A club's row stops changing at the kick-off of its own tie, so visitors keep seeing the table before the match.
// Run by hand with: node scripts/update-standings.mjs
import { readFile, writeFile } from 'node:fs/promises';

const FEED = process.env.FEED_BASE || 'https://site.api.espn.com/apis/v2/sports/soccer';
const file = (p) => new URL(`../data/${p}`, import.meta.url);
const norm = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

const data = JSON.parse(await readFile(file('fa-cup-r3.json'), 'utf8'));
const current = JSON.parse(await readFile(file('standings.json'), 'utf8'));
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const stamp = now.toISOString().slice(0, 19) + 'Z';

const kickoff = {};
for (const m of data.matches) kickoff[m.home] = kickoff[m.away] = new Date(m.kickoff);
const open = Object.entries(data.teams).filter(([code]) => now < kickoff[code]);
if (!open.length) { console.log('All ties have kicked off. Positions are frozen.'); process.exit(0); }

async function league(level) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${FEED}/eng.${level}/standings`, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const entries = (await res.json()).children?.[0]?.standings?.entries ?? [];
      const rows = new Map(entries.map((e) => {
        const v = (n) => e.stats.find((s) => s.name === n)?.value;
        return [norm(e.team.displayName), { pos: v('rank'), p: v('gamesPlayed'), gd: v('pointDifferential'), pts: v('points') }];
      }));
      const ranks = new Set([...rows.values()].map((r) => r.pos));
      const complete = [...rows.values()].every((r) => Object.values(r).every(Number.isFinite));
      if (rows.size < 20 || ranks.size !== rows.size || !complete) throw new Error('table looks incomplete');
      return rows;
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw last;
}

let changed = 0; const problems = [];
for (const level of [...new Set(open.map(([, t]) => t.div))].sort()) {
  let rows;
  try { rows = await league(level); } catch (e) { problems.push(`${data.divisions[level].name}: ${e.message}`); continue; }
  for (const [code, t] of open.filter(([, x]) => x.div === level)) {
    const r = rows.get(norm(t.feed));
    if (!r) { problems.push(`${t.name}: not found in the ${data.divisions[level].name} table`); continue; }
    current.teams[code] = { ...r, asOf: stamp }; changed++;
  }
}
if (changed) { current.updated = stamp; await writeFile(file('standings.json'), JSON.stringify(current, null, 1) + '\n'); }
console.log(`${changed} of ${open.length} open clubs updated, ${64 - open.length} frozen.`);
// Old positions stay in place for anything that failed. The non-zero exit makes GitHub send you an e-mail.
if (problems.length) { console.error('::warning::' + problems.join(' | ')); process.exit(1); }
