import type { Itinerary, Leg, Place } from '../types.ts';
import { meters, project, type Coord } from './geo.ts';
import type { Network, Window } from './network.ts';
import { offsets, unpack } from './pack.ts';
import { Search, type Access } from './raptor.ts';
import { WALK_SPEED, type Anchor, type Reach } from './walk.ts';

/** Longest walk to or from a stop, and longest trip entirely on foot. */
const MAX_ACCESS_M = 2000;
const MAX_WALK_M = 3200;
/** A pin attaches to all streets about this close, so any side of a building works. */
const PIN_SLACK_M = 40;

export interface Arrival { time: number; changes: number }
interface Node { place: Place; anchor: Anchor; reach: Reach; access: Access }

export class Shapes {
  private col: Record<string, Int32Array>;
  private start: Int32Array;
  constructor(bytes: Uint8Array) {
    this.col = unpack(bytes).col;
    this.start = offsets(this.col.size);
  }
  /** The part of a route's shape between two stops. */
  slice(shape: number, a: Coord, b: Coord): Coord[] | undefined {
    if (shape < 0) return;
    const pts: Coord[] = [];
    for (let i = this.start[shape]; i < this.start[shape + 1]; i++) pts.push([this.col.lat[i] / 1e5, this.col.lon[i] / 1e5]);
    const nearest = (p: Coord, from: number) => {
      let best = { i: -1, t: 0, d: Infinity };
      for (let i = from; i < pts.length - 1; i++) {
        const q = project(...p, ...pts[i], ...pts[i + 1]);
        if (q.d < best.d) best = { i, ...q };
      }
      return best;
    };
    const s = nearest(a, 0), e = nearest(b, Math.max(0, s.i));
    if (s.d > 150 || e.d > 150 || s.i + s.t >= e.i + e.t) return;
    const at = ({ i, t }: { i: number; t: number }): Coord =>
      [pts[i][0] + t * (pts[i + 1][0] - pts[i][0]), pts[i][1] + t * (pts[i + 1][1] - pts[i][1])];
    return [at(s), ...pts.slice(s.i + 1, e.i + 1), at(e)];
  }
}

/** Travel between a fixed set of places. Times are epoch seconds. */
export class Router {
  private net: Network;
  private shapes?: Shapes;
  private nodes: Node[];
  private walks: number[][];
  private seen = new Map<string, Arrival[][]>();
  searches = 0;

  constructor(net: Network, places: Place[], shapes?: Shapes) {
    this.net = net;
    this.shapes = shapes;
    this.nodes = places.map((place) => {
      const anchor = net.walk.anchor(place.lat, place.lon, PIN_SLACK_M);
      const reach = net.walk.from(anchor, MAX_WALK_M);
      const access: Access = [];
      net.doors.forEach((doors, h) => {
        const d = Math.min(...doors.map((a) => this.crow(place, a) > MAX_ACCESS_M ? Infinity : reach.to(a)));
        if (d <= MAX_ACCESS_M) access.push([h, Math.round(d / WALK_SPEED) + net.col.hubAccess[h]]);
      });
      return { place, anchor, reach, access };
    });
    this.walks = this.nodes.map((a) => this.nodes.map((b) => Math.round(a.reach.to(b.anchor) / WALK_SPEED)));
  }

  private crow = (p: Place, a: Anchor) => meters(p.lat, p.lon, a.lat, a.lon);

  /** Places with no stop within walking distance. */
  isolated = (i: number) => !this.nodes[i].access.length;

  private search(from: number, depart: number): { win: Window; run: Search } | undefined {
    const date = this.net.dateIndex(depart);
    if (date < 0) return;
    const win = this.net.window(date);
    this.searches++;
    return { win, run: new Search(this.net, win, this.nodes[from].access, depart - win.base) };
  }

  private best(from: number, to: number, depart: number, s: ReturnType<Router['search']>) {
    const walk = this.walks[from][to];
    const rides = s ? s.run.arrivals(this.nodes[to].access).map((a) => ({ ...a, time: a.time + s.win.base })) : [];
    const walked = Number.isFinite(walk) ? [{ rides: 0, hub: -1, time: depart + walk }] : [];
    // A ride that is no quicker than walking isn't worth offering.
    return [...walked, ...rides.filter((r) => !walked.length || r.time < walked[0].time)];
  }

  /** For every place: the best arrivals, trading time against changes. Whole minutes. */
  arrivals(from: number, depart: number): Arrival[][] {
    const key = `${from}@${depart}`;
    let out = this.seen.get(key);
    if (!out) {
      const s = this.search(from, depart);
      out = this.nodes.map((_, to) => to === from ? [{ time: depart, changes: 0 }] :
        this.best(from, to, depart, s).map((a) => ({ time: Math.ceil(a.time / 60) * 60, changes: Math.max(0, a.rides - 1) })));
      this.seen.set(key, out);
    }
    return out;
  }

  /** Full directions for one of the arrivals offered by `arrivals`. */
  itinerary(from: number, to: number, depart: number, pick: Arrival): Itinerary {
    const A = this.nodes[from], B = this.nodes[to];
    const ms = (s: number) => s * 1000;
    const walkLeg = (a: { name: string } & Coordish, b: { name: string } & Coordish, start: number, seconds: number, path: Coord[]): Leg =>
      ({ mode: 'WALK', from: a, to: b, start: ms(start), end: ms(start + seconds), path, meters: length(path) });
    if (from === to) return { start: ms(depart), end: ms(depart), changes: 0, legs: [] };

    const s = this.search(from, depart);
    const choice = this.best(from, to, depart, s)
      .find((a) => Math.ceil(a.time / 60) * 60 === pick.time && Math.max(0, a.rides - 1) === pick.changes)!;
    if (!choice.rides) {
      const leg = walkLeg(A.place, B.place, depart, this.walks[from][to], A.reach.path(B.anchor));
      return { start: leg.start, end: ms(pick.time), changes: 0, legs: [leg] };
    }

    const { win, run } = s!;
    const { first, steps } = run.trace(choice.hub, choice.rides);
    const legs: Leg[] = [];
    const door = (reach: Reach, hub: number) =>
      this.net.doors[hub].reduce((a, b) => (reach.to(b) < reach.to(a) ? b : a));
    const seconds = (access: Access, hub: number) => access.find(([h]) => h === hub)![1];
    for (const step of steps) {
      if (step.kind === 'walk') {
        const at = legs[legs.length - 1].end / 1000;
        let pair: [Anchor, Anchor] | undefined, d = Infinity, path: Coord[] = [];
        for (const a of this.net.doors[step.from]) {
          const reach = this.net.walk.from(a, 700);
          for (const b of this.net.doors[step.to]) if (reach.to(b) < d) { d = reach.to(b); pair = [a, b]; path = reach.path(b); }
        }
        const name = (h: number) => this.net.meta.hubs[h];
        if (pair) legs.push(walkLeg({ name: name(step.from), ...pick2(pair[0]) }, { name: name(step.to), ...pick2(pair[1]) }, at, step.seconds, path));
        continue;
      }
      const line = win.lines[step.line], n = line.hubs.length;
      const a = this.net.stopAt(line, step.board), b = this.net.stopAt(line, step.alight);
      const { name, color, text, mode } = this.net.meta.routes[this.net.col.patRoute[line.pattern]];
      legs.push({
        mode, from: a, to: b,
        start: ms(win.base + line.dep[step.trip * n + step.board]),
        end: ms(win.base + line.arr[step.trip * n + step.alight]),
        route: { name, color, text },
        headsign: this.net.meta.heads[this.net.col.patHead[line.pattern]],
        stops: step.alight - step.board,
        path: this.shapes?.slice(this.net.col.patShape[line.pattern], [a.lat, a.lon], [b.lat, b.lon]) ??
          this.net.stopsBetween(line, step.board, step.alight),
      });
    }
    // Leave as late as the first ride allows, rather than waiting at the stop.
    const toStop = seconds(A.access, first);
    const enter = door(A.reach, first);
    const leave = Math.max(depart, Math.floor((legs[0].start / 1000 - toStop - 60) / 60) * 60);
    legs.unshift(walkLeg(A.place, { name: this.net.meta.hubs[first], ...pick2(enter) }, leave, toStop, A.reach.path(enter)));
    const exit = door(B.reach, choice.hub);
    const last = legs[legs.length - 1].end / 1000;
    legs.push(walkLeg({ name: this.net.meta.hubs[choice.hub], ...pick2(exit) }, B.place, last,
      seconds(B.access, choice.hub), B.reach.path(exit).reverse()));
    return { start: ms(leave), end: ms(pick.time), changes: choice.rides - 1, legs };
  }
}

interface Coordish { lat: number; lon: number }
const pick2 = ({ lat, lon }: Coordish) => ({ lat, lon });
const length = (p: Coord[]) => p.reduce((s, c, i) => (i ? s + meters(...p[i - 1], ...c) : 0), 0);
