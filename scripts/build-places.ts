/**
 * Builds public/data/places.bin from OpenStreetMap extracts (see README).
 *   node scripts/build-places.ts areas.json addr.csv poi.json [more.json...]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { meters } from '../src/engine/geo.ts';
import { pack } from '../src/engine/pack.ts';
import { normalize } from '../src/engine/text.ts';

const [areaFile, addrFile, ...poiFiles] = process.argv.slice(2);
interface Point { lat: number; lon: number }
interface El { type: string; tags: Record<string, string>; lat?: number; lon?: number; center?: Point; members?: { role: string; geometry?: Point[] }[] }
const json = (f: string): El[] => JSON.parse(readFileSync(f, 'utf8')).elements;

// --- Towns (by boundary) and, inside Boston, the nearest neighbourhood.
const areaEls = json(areaFile);
const towns = areaEls.filter((e) => e.type === 'relation').map((r) => ({
  name: r.tags.name,
  rings: (r.members ?? []).filter((m) => m.geometry && m.role !== 'label').map((m) => m.geometry!.filter(Boolean)),
}));
const hoods = areaEls.filter((e) => e.type === 'node').map((n) => ({ name: n.tags.name, lat: n.lat!, lon: n.lon! }));
const inside = (p: Point, rings: Point[][]) => {
  let odd = false;
  for (const r of rings) for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i];
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) odd = !odd;
  }
  return odd;
};
const areas: string[] = [];
const areaIds = new Map<string, number>();
const cache = new Map<string, number>();
function areaOf(p: Point): number {
  const cell = `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
  let id = cache.get(cell);
  if (id !== undefined) return id;
  const town = towns.find((t) => inside(p, t.rings))?.name ?? '';
  let name = town;
  if (town === 'Boston' && hoods.length) {
    const near = hoods.map((h) => ({ h, d: meters(p.lat, p.lon, h.lat, h.lon) })).sort((a, b) => a.d - b.d)[0];
    if (near.d < 2500 && inside(near.h, towns.find((t) => t.name === 'Boston')!.rings)) name = `${near.h.name}, Boston`;
  }
  id = areaIds.get(name);
  if (id === undefined) { id = areas.length; areas.push(name); areaIds.set(name, id); }
  cache.set(cell, id);
  return id;
}

// --- Addresses, grouped by street and area.
interface Street { name: string; area: number; houses: Map<number, Point> }
const streets = new Map<string, Street>();
const grid = new Map<string, { p: Point; street: string }[]>();
const gridKey = (lat: number, lon: number) => `${Math.floor(lat * 1000)},${Math.floor(lon * 1000)}`;
for (const line of readFileSync(addrFile, 'utf8').split('\n')) {
  const [lat, lon, number, street] = line.split('|');
  const n = parseInt(number, 10);
  if (!street || !(n > 0 && n < 100_000)) continue;
  const p = { lat: +lat, lon: +lon }, area = areaOf(p), key = `${normalize(street)}|${area}`;
  let s = streets.get(key);
  if (!s) streets.set(key, (s = { name: street, area, houses: new Map() }));
  if (!s.houses.has(n)) s.houses.set(n, p);
  const g = gridKey(p.lat, p.lon);
  if (!grid.has(g)) grid.set(g, []);
  grid.get(g)!.push({ p, street });
}
/** The street a shop is on, so branches of a chain can be told apart. */
function streetNear(p: Point): string {
  let best = '', d = 90;
  for (const y of [-0.001, 0, 0.001]) for (const x of [-0.001, 0, 0.001]) {
    for (const c of grid.get(gridKey(p.lat + y, p.lon + x)) ?? []) {
      const m = meters(p.lat, p.lon, c.p.lat, c.p.lon);
      if (m < d) { d = m; best = c.street; }
    }
  }
  return best;
}

// --- Named places.
const SKIP = /^(parking_space|bench|waste_basket|bicycle_parking|vending_machine|parking_entrance|bicycle_rental|charging_station|clock|post_box|atm|fountain|shelter)$/;
interface Poi extends Point { name: string; alt: string; where: string; area: number; rank: number }
const pois: Poi[] = [];
const seen = new Map<string, Poi[]>();
for (const e of poiFiles.flatMap(json)) {
  const t = e.tags, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  if (!t?.name || lat === undefined || lon === undefined || SKIP.test(t.amenity ?? '')) continue;
  if (t.leisure === 'pitch' || t.place) continue;
  const rank =
    (t.wikidata || t.wikipedia ? (t['brand:wikidata'] && !t.wikidata ? 0 : 6) : 0) +
    (/^(university|college|hospital)$/.test(t.amenity ?? '') || t.aeroway === 'aerodrome' ? 8 : 0) +
    (/^(library|theatre)$/.test(t.amenity ?? '') || /^(museum|attraction|zoo|aquarium)$/.test(t.tourism ?? '') || t.leisure === 'stadium' ? 6 : 0) +
    (t.leisure === 'park' ? 5 : 0) + (e.type === 'relation' ? 2 : 0) - (t.amenity === 'parking' ? 20 : 0);
  const key = normalize(t.name);
  const poi: Poi = {
    name: t.name, lat, lon, rank, area: areaOf({ lat, lon }),
    alt: [t.short_name, t.alt_name, t.official_name].filter((x) => x && normalize(x) !== key).join(';'),
    where: t['addr:street'] ? [t['addr:housenumber']?.split(/[;,]/)[0], t['addr:street']].filter(Boolean).join(' ') : streetNear({ lat, lon }),
  };
  // The same place is often mapped as both a point and a building.
  const twin = seen.get(key)?.find((o) => meters(o.lat, o.lon, lat, lon) < 150);
  if (twin) { if (rank > twin.rank) Object.assign(twin, poi, { where: poi.where || twin.where }); continue; }
  if (!seen.has(key)) seen.set(key, []);
  seen.get(key)!.push(poi);
  pois.push(poi);
}

const e5 = (x: number) => Math.round(x * 1e5);
const list = [...streets.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
const houses = list.map((s) => [...s.houses].sort((a, b) => a[0] - b[0]));
const flat = houses.flat();
const gz = gzipSync(pack(
  { areas, streets: list.map((s) => s.name), pois: pois.map((p) => [p.name, p.where, p.alt]) },
  {
    poiLat: pois.map((p) => e5(p.lat)), poiLon: pois.map((p) => e5(p.lon)), poiArea: pois.map((p) => p.area), poiRank: pois.map((p) => p.rank),
    streetArea: list.map((s) => s.area), streetHouses: houses.map((h) => h.length),
    houseNumber: flat.map((h) => h[0]), houseLat: flat.map((h) => e5(h[1].lat)), houseLon: flat.map((h) => e5(h[1].lon)),
  },
), { level: 9 });
writeFileSync('public/data/places.bin', gz);
console.log(`${pois.length} places, ${list.length} streets, ${flat.length} addresses, ${areas.length} areas, ${(gz.length / 1e6).toFixed(2)} MB`);
