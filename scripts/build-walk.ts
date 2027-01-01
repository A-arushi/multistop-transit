/**
 * Builds public/data/walk.bin from Overpass JSON files (see README).
 *   node scripts/build-walk.ts a.json b.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { simplify, type Coord } from '../src/engine/geo.ts';
import { pack } from '../src/engine/pack.ts';

const BOUNDS = { s: 42.22, n: 42.45, w: -71.2, e: -70.98 };
interface Way { type: string; id: number; tags: Record<string, string>; geometry: { lat: number; lon: number }[] }

const ways = new Map<number, Way>();
for (const f of process.argv.slice(2)) {
  for (const w of JSON.parse(readFileSync(f, 'utf8')).elements as Way[]) if (w.type === 'way') ways.set(w.id, w);
}

const yes = new Set(['yes', 'designated', 'permissive', 'official']);
const walkable = ({ tags: t }: Way) => {
  if (yes.has(t.foot)) return true;
  if (['no', 'private', 'use_sidepath', 'customers'].includes(t.foot)) return false;
  if (['no', 'private'].includes(t.access)) return false;
  if (t.service === 'driveway') return false;
  if (/^trunk/.test(t.highway)) return /both|left|right|yes|separate/.test(t.sidewalk ?? '');
  return true;
};

const key = (p: { lat: number; lon: number }) => `${p.lat},${p.lon}`;
const kept = [...ways.values()].filter(walkable);
const uses = new Map<string, number>();
for (const w of kept) {
  w.geometry.forEach((p, i) => {
    const end = i === 0 || i === w.geometry.length - 1;
    uses.set(key(p), (uses.get(key(p)) ?? 0) + (end ? 2 : 1));
  });
}

const ids = new Map<string, number>();
const coords: [number, number][] = [];
const node = (p: { lat: number; lon: number }) => {
  const k = key(p);
  let id = ids.get(k);
  if (id === undefined) {
    id = coords.length;
    ids.set(k, id);
    coords.push([Math.round(p.lat * 1e5), Math.round(p.lon * 1e5)]);
  }
  return id;
};
const adj: Set<number>[] = [];
const link = (a: number, b: number) => {
  if (a === b) return;
  (adj[a] ??= new Set()).add(b);
  (adj[b] ??= new Set()).add(a);
};
for (const w of kept) {
  let run = [w.geometry[0]];
  for (const p of w.geometry.slice(1)) {
    run.push(p);
    if (uses.get(key(p))! < 2) continue;
    const pts = run.map((q): Coord => [q.lat, q.lon]);
    const idx = simplify(pts, 5);
    for (let i = 1; i < idx.length; i++) link(node(run[idx[i - 1]]), node(run[idx[i]]));
    run = [p];
  }
}

// Keep only the main connected network, so no pin lands on an unreachable fragment.
const comp = new Int32Array(coords.length).fill(-1);
let bestComp = -1, bestSize = 0;
for (let s = 0, c = 0; s < coords.length; s++) {
  if (comp[s] !== -1) continue;
  const stack = [s];
  let size = 0;
  comp[s] = c;
  while (stack.length) {
    const x = stack.pop()!;
    size++;
    for (const y of adj[x] ?? []) if (comp[y] === -1) { comp[y] = c; stack.push(y); }
  }
  if (size > bestSize) { bestSize = size; bestComp = c; }
  c++;
}
// Order by small tiles so neighbours get similar numbers, which compresses well.
const order = coords.map((_, i) => i).filter((i) => comp[i] === bestComp);
const tile = (i: number) => Math.floor(coords[i][0] / 200) * 1e5 + Math.floor((coords[i][1] + 7_200_000) / 200);
order.sort((a, b) => tile(a) - tile(b) || coords[a][0] - coords[b][0]);
const rank = new Int32Array(coords.length).fill(-1);
order.forEach((o, r) => (rank[o] = r));
const degree: number[] = [], to: number[] = [];
order.forEach((o, r) => {
  const out = [...adj[o]].map((x) => rank[x]).filter((x) => x > r).sort((a, b) => a - b);
  degree.push(out.length);
  to.push(...out);
});

const gz = gzipSync(
  pack({ bounds: BOUNDS }, { lat: order.map((o) => coords[o][0]), lon: order.map((o) => coords[o][1]), degree, to }),
  { level: 9 },
);
writeFileSync('public/data/walk.bin', gz);
console.log(`walk: ${ways.size} ways, ${order.length} of ${coords.length} nodes, ${to.length} edges, ${(gz.length / 1e6).toFixed(2)} MB`);
