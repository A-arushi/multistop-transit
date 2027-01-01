import { zonedTime } from '../format.ts';
import { REGION } from '../region.ts';
import type { Coord } from './geo.ts';
import { offsets, unpack } from './pack.ts';
import type { Anchor, WalkGraph } from './walk.ts';

interface Route { name: string; color: string; text: string; mode: string }
interface Meta { version: string; dates: string[]; hubs: string[]; heads: string[]; routes: Route[] }

/** Trips of one pattern around one date, ordered so none overtakes another. */
export interface Line {
  pattern: number;
  /** Stop sequence, as hubs. */
  hubs: Int32Array;
  flags: Int32Array;
  trips: number;
  /** [trip * stops + stop], seconds from the window's base. */
  arr: Int32Array;
  dep: Int32Array;
}
export interface Window {
  /** Epoch seconds that times are relative to. */
  base: number;
  lines: Line[];
  /** Lines calling at each hub, as [line, position] pairs. */
  callsStart: Int32Array;
  calls: Int32Array;
}

const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;

export class Network {
  meta: Meta;
  col: Record<string, Int32Array>;
  walk: WalkGraph;
  hubCount: number;
  /** Street anchors of every hub's entrances. */
  doors: Anchor[][];
  footStart: Int32Array;
  /** Hubs served by anything other than buses. */
  railHubs = new Set<number>();
  patStart: Int32Array;
  private tripStart: Int32Array;
  private profStart: Int32Array;
  private services: Set<number>[];
  private windows = new Map<number, Window>();

  constructor(bytes: Uint8Array, walk: WalkGraph) {
    const { meta, col } = unpack<Meta>(bytes);
    this.meta = meta;
    this.col = col;
    this.walk = walk;
    this.hubCount = meta.hubs.length;
    this.footStart = offsets(col.footCount);
    this.patStart = offsets(col.patStops);
    this.tripStart = offsets(col.patTrips);
    this.profStart = offsets(col.profLength);
    for (let p = 0; p < col.patStops.length; p++) {
      if (meta.routes[col.patRoute[p]].mode === 'BUS') continue;
      for (let i = this.patStart[p]; i < this.patStart[p + 1]; i++) this.railHubs.add(col.stopHub[col.stopSeq[i]]);
    }
    const points = offsets(col.hubPoints);
    this.doors = meta.hubs.map((_, h) => {
      const out: Anchor[] = [];
      for (let i = points[h]; i < points[h + 1]; i++) out.push(walk.anchor(col.pointLat[i] / 1e5, col.pointLon[i] / 1e5));
      return out;
    });
    const days = offsets(col.serviceDays);
    this.services = meta.dates.map(() => new Set());
    for (let s = 0; s < col.serviceDays.length; s++) {
      for (let i = days[s]; i < days[s + 1]; i++) this.services[col.serviceDates[i]].add(s);
    }
  }

  /** First and last dates that can be planned. */
  get firstDate() { return iso(this.meta.dates[0]); }
  get lastDate() { return iso(this.meta.dates[this.meta.dates.length - 1]); }

  dateIndex(epoch: number): number {
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: REGION.tz }).format(epoch * 1000);
    return this.meta.dates.indexOf(local.replaceAll('-', ''));
  }

  /** GTFS times count from "noon minus 12 h", which stays right when clocks change. */
  private serviceBase = (i: number) => zonedTime(`${iso(this.meta.dates[i])}T12:00`, REGION.tz).getTime() / 1000 - 43_200;

  /** Everything running on a date, plus the nights either side. */
  window(date: number): Window {
    const cached = this.windows.get(date);
    if (cached) return cached;
    const { col } = this;
    const base = this.serviceBase(date);
    const days = [date - 1, date, date + 1]
      .filter((d) => d >= 0 && d < this.meta.dates.length)
      .map((d) => ({ on: this.services[d], shift: this.serviceBase(d) - base }));
    const lines: Line[] = [];
    for (let p = 0; p < col.patStops.length; p++) {
      const n = col.patStops[p], s0 = this.patStart[p];
      const rows: { arr: number[]; dep: number[] }[] = [];
      for (const { on, shift } of days) {
        for (let t = this.tripStart[p]; t < this.tripStart[p + 1]; t++) {
          if (!on.has(col.tripService[t])) continue;
          const start = col.tripStart[t] + shift;
          const f = this.profStart[col.tripProfile[t]];
          const arr = [start], dep = [start];
          for (let k = 1; k < n; k++) {
            arr.push(start + col.profTimes[f + 2 * (k - 1)]);
            dep.push(start + col.profTimes[f + 2 * (k - 1) + 1]);
          }
          rows.push({ arr, dep });
        }
      }
      rows.sort((a, b) => a.dep[0] - b.dep[0]);
      // Put a trip that overtakes an earlier one on a separate line.
      const groups: (typeof rows)[] = [];
      for (const r of rows) {
        const g = groups.find((x) => {
          const last = x[x.length - 1];
          return last.dep.every((d, k) => d <= r.dep[k] && last.arr[k] <= r.arr[k]);
        });
        if (g) g.push(r); else groups.push([r]);
      }
      const hubs = col.stopSeq.subarray(s0, s0 + n).map((s) => col.stopHub[s]);
      const flags = col.stopFlags.subarray(s0, s0 + n);
      for (const g of groups) {
        lines.push({
          pattern: p, hubs, flags, trips: g.length,
          arr: Int32Array.from(g.flatMap((r) => r.arr)), dep: Int32Array.from(g.flatMap((r) => r.dep)),
        });
      }
    }
    const count = new Int32Array(this.hubCount);
    for (const l of lines) for (const h of l.hubs) count[h]++;
    const callsStart = offsets(count);
    const calls = new Int32Array(callsStart[this.hubCount] * 2);
    const at = callsStart.slice();
    lines.forEach((l, i) => l.hubs.forEach((h, k) => {
      calls[at[h] * 2] = i;
      calls[at[h]++ * 2 + 1] = k;
    }));
    const w = { base, lines, callsStart, calls };
    this.windows.set(date, w);
    if (this.windows.size > 4) this.windows.delete(this.windows.keys().next().value!);
    return w;
  }

  /** Where a platform is, for drawing and naming a ride. */
  stopAt(line: Line, k: number): { name: string; lat: number; lon: number } {
    const s = this.col.stopSeq[this.patStart[line.pattern] + k];
    return { name: this.meta.hubs[this.col.stopHub[s]], lat: this.col.stopLat[s] / 1e5, lon: this.col.stopLon[s] / 1e5 };
  }
  stopsBetween(line: Line, from: number, to: number): Coord[] {
    const out: Coord[] = [];
    for (let k = from; k <= to; k++) { const s = this.stopAt(line, k); out.push([s.lat, s.lon]); }
    return out;
  }
}
