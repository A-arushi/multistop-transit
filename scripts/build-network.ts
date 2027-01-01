/**
 * Builds public/data/{network,shapes}.bin from the MBTA GTFS feed.
 *   node scripts/build-network.ts path/to/MBTA_GTFS.zip
 * Needs `unzip`, and public/data/walk.bin for walking transfers.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { simplify, type Coord } from '../src/engine/geo.ts';
import { pack } from '../src/engine/pack.ts';
import { WalkGraph, WALK_SPEED, nearby } from '../src/engine/walk.ts';

const zip = process.argv[2];
if (!zip) throw new Error('Usage: node scripts/build-network.ts MBTA_GTFS.zip');
const MAX_TRANSFER_M = 600;

function split(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') cur += c;
      else if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}
async function table<K extends string>(name: string, fields: K[], each: (row: Record<K, string>) => void) {
  const child = spawn('unzip', ['-p', zip, `${name}.txt`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = new Promise<number | null>((r) => child.on('close', r));
  let at: [K, number][] | undefined;
  for await (const line of createInterface({ input: child.stdout })) {
    const cells = split(line);
    if (!at) {
      at = fields.map((f) => [f, cells.indexOf(f)]);
      const missing = at.find(([, i]) => i < 0);
      if (missing) throw new Error(`${name}.txt has no ${missing[0]} column`);
      continue;
    }
    const row = {} as Record<K, string>;
    for (const [f, i] of at) row[f] = cells[i];
    each(row);
  }
  if (await closed) throw new Error(`Could not read ${name}.txt`);
}
const seconds = (t: string) => {
  const [h, m, s] = t.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};
const group = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
};

// --- Calendar: which services run on which dates, from yesterday onwards.
let feed = { start: '', end: '', version: '' };
await table('feed_info', ['feed_start_date', 'feed_end_date', 'feed_version'], (r) => {
  feed = { start: r.feed_start_date, end: r.feed_end_date, version: r.feed_version };
});
const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll('-', '');
const utc = (s: string) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6)));
const from = [ymd(new Date(Date.now() - 2 * 86_400_000)), feed.start].sort()[1];
const dates: string[] = [];
for (let d = utc(from); ymd(d) <= feed.end; d = new Date(d.getTime() + 86_400_000)) dates.push(ymd(d));
if (!dates.length) throw new Error(`The feed ended on ${feed.end}`);
const runs = new Map<string, Set<number>>();
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
await table('calendar', ['service_id', 'start_date', 'end_date', ...DAYS], (r) => {
  runs.set(r.service_id, new Set(dates.flatMap((d, i) =>
    d >= r.start_date && d <= r.end_date && r[DAYS[utc(d).getUTCDay()]] === '1' ? [i] : [])));
});
await table('calendar_dates', ['service_id', 'date', 'exception_type'], (r) => {
  const i = dates.indexOf(r.date);
  if (i < 0) return;
  if (!runs.has(r.service_id)) runs.set(r.service_id, new Set());
  if (r.exception_type === '1') runs.get(r.service_id)!.add(i); else runs.get(r.service_id)!.delete(i);
});
const services = [...runs].filter(([, on]) => on.size).map(([id]) => id);
const serviceIndex = new Map(services.map((s, i) => [s, i]));

// --- Routes, trips, stop times.
const MODES: Record<string, string> = { 0: 'TRAM', 1: 'SUBWAY', 2: 'REGIONAL_RAIL', 3: 'BUS', 4: 'FERRY' };
const routes = new Map<string, { name: string; color: string; text: string; mode: string; type: string }>();
await table('routes', ['route_id', 'route_short_name', 'route_long_name', 'route_type', 'route_color', 'route_text_color'], (r) => {
  routes.set(r.route_id, {
    name: r.route_short_name && r.route_type === '3' ? r.route_short_name : r.route_long_name,
    color: r.route_color, text: r.route_text_color, mode: MODES[r.route_type] ?? 'BUS', type: r.route_type,
  });
});
interface Trip { route: string; head: string; shape: string; service: number; times: number[][] }
const trips = new Map<string, Trip>();
await table('trips', ['trip_id', 'route_id', 'service_id', 'trip_headsign', 'shape_id'], (r) => {
  const service = serviceIndex.get(r.service_id);
  if (service !== undefined && routes.has(r.route_id)) {
    trips.set(r.trip_id, { route: r.route_id, head: r.trip_headsign, shape: r.shape_id, service, times: [] });
  }
});
const stopIds = new Map<string, number>();
const stopNames: string[] = [];
await table('stop_times', ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'pickup_type', 'drop_off_type'], (r) => {
  const t = trips.get(r.trip_id);
  if (!t) return;
  let s = stopIds.get(r.stop_id);
  if (s === undefined) { s = stopNames.length; stopIds.set(r.stop_id, s); stopNames.push(r.stop_id); }
  const flags = (r.pickup_type === '1' ? 1 : 0) | (r.drop_off_type === '1' ? 2 : 0);
  t.times.push([+r.stop_sequence, seconds(r.arrival_time), seconds(r.departure_time), s, flags]);
});

// --- Hubs: a station with all its platforms and entrances, or a single street stop.
interface StopRow { stop_name: string; lat: number; lon: number; parent_station: string; location_type: string }
const stops = new Map<string, StopRow>();
const entrances = new Map<string, string[]>();
await table('stops', ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'parent_station', 'location_type'], (r) => {
  stops.set(r.stop_id, { ...r, lat: +r.stop_lat, lon: +r.stop_lon });
  if (r.location_type === '2' && r.parent_station) group(entrances, r.parent_station, r.stop_id);
});
const stopModes = new Map<number, Set<string>>();
for (const t of trips.values()) for (const [, , , s] of t.times) {
  if (!stopModes.has(s)) stopModes.set(s, new Set());
  stopModes.get(s)!.add(routes.get(t.route)!.type);
}
interface Hub { name: string; stops: string[]; types: Set<string>; station?: string }
const hubs = new Map<string, Hub>();
const stopHub: number[] = [];
const hubKeys = new Map<string, number>();
stopNames.forEach((id, s) => {
  const stop = stops.get(id)!;
  const types = stopModes.get(s) ?? new Set();
  const parent = stop.parent_station && stops.get(stop.parent_station);
  // Street bus stops near a station stay separate; busways inside it share its name.
  const inside = parent && (![...types].every((t) => t === '3') || stop.stop_name === parent.stop_name);
  const key = inside ? stop.parent_station : id;
  if (!hubs.has(key)) {
    hubKeys.set(key, hubs.size);
    hubs.set(key, { name: inside ? parent.stop_name : stop.stop_name, stops: [], types: new Set(), station: inside ? key : undefined });
  }
  const h = hubs.get(key)!;
  h.stops.push(id);
  for (const t of types) h.types.add(t);
  stopHub[s] = hubKeys.get(key)!;
});
const hubList = [...hubs.values()];
const hubPoints = hubList.map((h) => {
  const doors = h.station ? entrances.get(h.station) : undefined;
  const pts = (doors ?? h.stops).map((id) => stops.get(id)!);
  const seen = new Map(pts.map((p) => [`${p.lat.toFixed(4)},${p.lon.toFixed(4)}`, p]));
  return [...seen.values()].map((p): Coord => [p.lat, p.lon]);
});
/** Street door to platform, and platform to platform within one station. */
const hubAccess = hubList.map((h) => (h.station && entrances.has(h.station) ? 60 : 0));
const hubChange = hubList.map((h, i) => (!hubAccess[i] ? 0 : h.types.has('2') && h.types.size > 1 ? 240 : 120));

// --- Patterns: trips with the same route, sign and stops share one.
interface Pattern { route: string; head: string; stops: number[]; flags: number[]; shapes: Map<string, number>; trips: { start: number; profile: number; service: number }[] }
const patterns = new Map<string, Pattern>();
const profiles = new Map<string, number>();
const profileRows: number[][] = [];
for (const t of trips.values()) {
  if (t.times.length < 2) continue;
  t.times.sort((a, b) => a[0] - b[0]);
  const seq = t.times.map((x) => x[3]), flags = t.times.map((x) => x[4]);
  const key = `${t.route}|${t.head}|${seq}|${flags}`;
  let p = patterns.get(key);
  if (!p) patterns.set(key, (p = { route: t.route, head: t.head, stops: seq, flags, shapes: new Map(), trips: [] }));
  p.shapes.set(t.shape, (p.shapes.get(t.shape) ?? 0) + 1);
  const start = t.times[0][2];
  // Offsets from the first departure: departure and arrival at each later stop.
  const row = t.times.flatMap((x, i) => (i ? [x[1] - start, x[2] - start] : []));
  const rk = row.join();
  let profile = profiles.get(rk);
  if (profile === undefined) { profile = profileRows.length; profiles.set(rk, profile); profileRows.push(row); }
  p.trips.push({ start, profile, service: t.service });
}
const pats = [...patterns.values()];
for (const p of pats) p.trips.sort((a, b) => a.start - b.start);

// --- Walking transfers between hubs, keeping only the nearest place to catch each pattern.
const graph = new WalkGraph(gunzipSync(readFileSync('public/data/walk.bin')));
const anchors = hubPoints.map((pts) => pts.map(([a, b]) => graph.anchor(a, b)));
const boards: Set<number>[] = hubList.map(() => new Set());
pats.forEach((p, i) => p.stops.forEach((s, k) => { if (!(p.flags[k] & 1)) boards[stopHub[s]].add(i); }));
const footCount: number[] = [], footTo: number[] = [], footSec: number[] = [];
hubList.forEach((_, h) => {
  const near = new Map<number, number>();
  for (const anchor of anchors[h]) {
    const reach = graph.from(anchor, MAX_TRANSFER_M);
    hubPoints.forEach((pts, k) => {
      if (k === h) return;
      pts.forEach(([la, lo], j) => {
        if (!nearby(anchor.lat, anchor.lon, la, lo, MAX_TRANSFER_M)) return;
        const d = reach.to(anchors[k][j]);
        if (d < (near.get(k) ?? Infinity)) near.set(k, d);
      });
    });
  }
  const seen = new Set(boards[h]);
  const keep: [number, number][] = [];
  for (const [k, d] of [...near].sort((a, b) => a[1] - b[1])) {
    const fresh = [...boards[k]].filter((p) => !seen.has(p));
    if (!fresh.length) continue;
    fresh.forEach((p) => seen.add(p));
    keep.push([k, Math.round(d / WALK_SPEED) + hubAccess[h] + hubAccess[k]]);
  }
  keep.sort((a, b) => a[0] - b[0]);
  footCount.push(keep.length);
  for (const [k, s] of keep) { footTo.push(k); footSec.push(s); }
});

// --- Shapes, drawn on the map only.
const shapeOf = pats.map((p) => [...p.shapes].sort((a, b) => b[1] - a[1])[0][0]);
const wanted = [...new Set(shapeOf)].filter(Boolean);
const shapePts = new Map<string, [number, Coord][]>(wanted.map((s) => [s, []]));
await table('shapes', ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'], (r) => {
  shapePts.get(r.shape_id)?.push([+r.shape_pt_sequence, [+r.shape_pt_lat, +r.shape_pt_lon]]);
});
const shapes = wanted.map((s) => {
  const pts = shapePts.get(s)!.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return pts.length ? simplify(pts, 5).map((i) => pts[i]) : [];
});
const shapeIndex = new Map(wanted.map((s, i) => [s, i]));

// --- Write.
const routeIds = [...new Set(pats.map((p) => p.route))];
const heads = [...new Set(pats.map((p) => p.head))];
const e5 = (x: number) => Math.round(x * 1e5);
const allTrips = pats.flatMap((p) => p.trips);
const save = (name: string, bytes: Uint8Array) => {
  const gz = gzipSync(bytes, { level: 9 });
  writeFileSync(`public/data/${name}.bin`, gz);
  return `${name} ${(gz.length / 1e6).toFixed(2)} MB`;
};
const a = save('network', pack(
  {
    version: feed.version, dates, heads,
    hubs: hubList.map((h) => h.name),
    routes: routeIds.map((r) => { const { name, color, text, mode } = routes.get(r)!; return { name, color, text, mode }; }),
  },
  {
    hubAccess, hubChange,
    hubPoints: hubPoints.map((p) => p.length),
    pointLat: hubPoints.flat().map((p) => e5(p[0])), pointLon: hubPoints.flat().map((p) => e5(p[1])),
    stopHub,
    stopLat: stopNames.map((s) => e5(stops.get(s)!.lat)), stopLon: stopNames.map((s) => e5(stops.get(s)!.lon)),
    patRoute: pats.map((p) => routeIds.indexOf(p.route)), patHead: pats.map((p) => heads.indexOf(p.head)),
    patShape: shapeOf.map((s) => shapeIndex.get(s) ?? -1),
    patStops: pats.map((p) => p.stops.length), patTrips: pats.map((p) => p.trips.length),
    stopSeq: pats.flatMap((p) => p.stops), stopFlags: pats.flatMap((p) => p.flags),
    tripStart: allTrips.map((t) => t.start), tripProfile: allTrips.map((t) => t.profile), tripService: allTrips.map((t) => t.service),
    profLength: profileRows.map((r) => r.length), profTimes: profileRows.flat(),
    serviceDays: services.map((s) => runs.get(s)!.size), serviceDates: services.flatMap((s) => [...runs.get(s)!].sort((x, y) => x - y)),
    footCount, footTo, footSec,
  },
));
const b = save('shapes', pack({}, {
  size: shapes.map((s) => s.length),
  lat: shapes.flat().map((p) => e5(p[0])), lon: shapes.flat().map((p) => e5(p[1])),
}));
console.log(`${feed.version}: ${dates[0]} to ${dates.at(-1)}`);
console.log(`${hubList.length} hubs, ${pats.length} patterns, ${allTrips.length} trips, ${profileRows.length} profiles, ${footTo.length} transfers`);
console.log(a, '|', b);
