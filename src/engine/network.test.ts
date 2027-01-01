/** Runs against the real built data; `npm run data` creates it. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { Network } from './network';
import { pack, unpack } from './pack';
import { Search } from './raptor';
import { Router } from './router';
import { WalkGraph } from './walk';

const file = (n: string) => gunzipSync(readFileSync(`public/data/${n}.bin`));
const net = new Network(file('network'), new WalkGraph(file('walk')));
// The next midweek day, so the test follows whatever dates the current feed covers.
const midweek = net.meta.dates.findIndex((d, i) =>
  i > 1 && [2, 3, 4].includes(new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T12:00Z`).getUTCDay()));
const date = midweek > 0 ? midweek : 1;
const win = net.window(date);

it('packs and unpacks numbers', () => {
  const xs = [0, -1, 5, 2_000_000_000, -2_000_000_000, 127, 128];
  expect([...unpack(pack({}, { xs })).col.xs]).toEqual(xs);
});

it('has no overtaking within a line', () => {
  // Counted rather than asserted one by one: there are several hundred thousand.
  let overtakes = 0;
  for (const l of win.lines) {
    const n = l.hubs.length;
    for (let i = n; i < l.dep.length; i++) if (l.dep[i] < l.dep[i - n] || l.arr[i] < l.arr[i - n]) overtakes++;
  }
  expect(overtakes).toBe(0);
});

/** A second, unrelated method: scan every vehicle hop in time order. */
function scan(origin: number, depart: number) {
  const hops: [dep: number, arr: number, from: number, to: number, id: number, flagsA: number, flagsB: number][] = [];
  let id = 0;
  for (const l of win.lines) {
    const n = l.hubs.length;
    for (let t = 0; t < l.trips; t++, id++) for (let k = 0; k + 1 < n; k++) {
      const dep = l.dep[t * n + k];
      if (dep >= depart && dep < depart + 4 * 3600) hops.push([dep, l.arr[t * n + k + 1], l.hubs[k], l.hubs[k + 1], id, l.flags[k], l.flags[k + 1]]);
    }
  }
  hops.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // Ready times: on foot from elsewhere, and after a ride (which owes change time).
  const ready = new Float64Array(net.hubCount).fill(Infinity);
  const arrive = new Float64Array(net.hubCount).fill(Infinity);
  ready[origin] = depart;
  const aboard = new Set<number>();
  for (const [dep, arr, from, to, trip, fa, fb] of hops) {
    if (!aboard.has(trip) && ready[from] + 60 <= dep && !(fa & 1)) aboard.add(trip);
    if (!aboard.has(trip) || fb & 2) continue;
    if (arr < arrive[to]) {
      arrive[to] = arr;
      ready[to] = Math.min(ready[to], arr + net.col.hubChange[to]);
      for (let f = net.footStart[to]; f < net.footStart[to + 1]; f++) {
        const h = net.col.footTo[f];
        ready[h] = Math.min(ready[h], arr + net.col.footSec[f]);
      }
    }
  }
  return arrive;
}

it('finds the same arrivals as an independent method', () => {
  const origins = ['Harvard', 'Ruggles', 'Lynn', 'Maverick'].map((n) => net.meta.hubs.indexOf(n));
  for (const origin of origins) for (const hour of [8, 17]) {
    const depart = hour * 3600;
    const truth = scan(origin, depart);
    const s = new Search(net, win, [[origin, 0]], depart);
    let compared = 0, same = 0, impossible = 0;
    for (let h = 0; h < net.hubCount; h++) {
      if (h === origin || truth[h] > depart + 2 * 3600) continue;
      const mine = Math.min(...s.rounds.slice(1).map((r) => r.rideAt[h]));
      compared++;
      if (mine < truth[h]) impossible++;
      if (mine === truth[h]) same++;
    }
    expect(impossible).toBe(0);
    expect(compared).toBeGreaterThan(300);
    // The search stops at 5 rides; the scan doesn't.
    expect(same / compared).toBeGreaterThan(0.995);
  }
});

it('gives directions whose times join up', () => {
  const places = [[42.3734, -71.119], [42.3394, -71.094], [42.3163, -71.0342]].map(([lat, lon], i) => ({ name: `${i}`, lat, lon }));
  const router = new Router(net, places);
  const depart = win.base + 9 * 3600;
  for (const to of [1, 2]) for (const pick of router.arrivals(0, depart)[to]) {
    const it = router.itinerary(0, to, depart, pick);
    expect(it.start).toBeGreaterThanOrEqual(depart * 1000);
    it.legs.forEach((l, i) => {
      expect(l.end).toBeGreaterThanOrEqual(l.start);
      expect(l.path.length).toBeGreaterThan(1);
      if (i) expect(l.start).toBeGreaterThanOrEqual(it.legs[i - 1].end);
    });
    expect(it.end - it.legs.at(-1)!.end).toBeLessThan(60_000);
  }
});
