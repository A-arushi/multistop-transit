import type { Network, Window } from './network.ts';

export const MAX_RIDES = 5;
/** Be at the stop this long before a departure. */
const SLACK = 60;
const NEVER = 2 ** 30;

/** Ways to reach a hub on foot, in seconds. */
export type Access = [hub: number, seconds: number][];

interface RoundLog {
  /** Ride that reached each hub: line, trip, board position, alight position. */
  ride: Int32Array;
  rideAt: Int32Array;
  /** When the next vehicle can be boarded: after the in-station change, or after walking in. */
  ready: Int32Array;
  /** Hub walked from to be `ready`, or -1 if by riding here. */
  walkedFrom: Int32Array;
}
export interface RideStep { kind: 'ride'; line: number; trip: number; board: number; alight: number }
export interface WalkStep { kind: 'walk'; from: number; to: number; seconds: number }

/**
 * Round-based search (RAPTOR). Round k holds the earliest arrival at every hub
 * using k vehicles, so one run answers every destination at once.
 */
export class Search {
  rounds: RoundLog[] = [];
  private win: Window;

  constructor(net: Network, win: Window, access: Access, depart: number) {
    this.win = win;
    const H = net.hubCount;
    const bestRide = new Int32Array(H).fill(NEVER);
    const bestReady = new Int32Array(H).fill(NEVER);
    const first = this.round(H);
    let marked: number[] = [];
    for (const [h, s] of access) {
      if (depart + s < first.ready[h]) {
        if (first.ready[h] === NEVER) marked.push(h);
        first.ready[h] = bestReady[h] = depart + s;
      }
    }
    this.rounds.push(first);
    const { lines, calls, callsStart } = win;
    const { footTo, footSec, hubChange } = net.col;
    const firstCall = new Int32Array(lines.length);

    for (let r = 1; r <= MAX_RIDES && marked.length; r++) {
      const prev = this.rounds[r - 1];
      const cur = this.round(H);
      const touched: number[] = [];
      firstCall.fill(-1);
      for (const h of marked) {
        for (let c = callsStart[h]; c < callsStart[h + 1]; c++) {
          const l = calls[c * 2], k = calls[c * 2 + 1];
          if (firstCall[l] === -1) touched.push(l);
          if (firstCall[l] === -1 || k < firstCall[l]) firstCall[l] = k;
        }
      }
      const reached = new Set<number>();
      for (const l of touched) {
        const { hubs, arr, dep, trips, flags } = lines[l];
        const n = hubs.length;
        let trip = -1, board = -1;
        for (let k = firstCall[l]; k < n; k++) {
          const h = hubs[k];
          if (trip >= 0 && !(flags[k] & 2)) {
            const t = arr[trip * n + k];
            if (t < bestRide[h]) {
              bestRide[h] = cur.rideAt[h] = t;
              cur.ride.set([l, trip, board, k], h * 4);
              reached.add(h);
            }
          }
          if (flags[k] & 1 || prev.ready[h] === NEVER) continue;
          const t = prev.ready[h] + SLACK;
          if (trip >= 0 && dep[trip * n + k] < t) continue;
          // First trip leaving at or after t; trips on a line never overtake.
          let lo = 0, hi = trip >= 0 ? trip : trips;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (dep[mid * n + k] >= t) hi = mid; else lo = mid + 1;
          }
          if (lo < trips && (trip === -1 || lo < trip)) { trip = lo; board = k; }
        }
      }
      const boardable = new Set<number>();
      for (const h of reached) {
        const t = cur.rideAt[h];
        if (t + hubChange[h] < bestReady[h]) {
          bestReady[h] = cur.ready[h] = t + hubChange[h];
          cur.walkedFrom[h] = -1;
          boardable.add(h);
        }
        for (let f = net.footStart[h]; f < net.footStart[h + 1]; f++) {
          const to = footTo[f], a = t + footSec[f];
          if (a < bestReady[to]) {
            bestReady[to] = cur.ready[to] = a;
            cur.walkedFrom[to] = h;
            boardable.add(to);
          }
        }
      }
      marked = [...boardable];
      this.rounds.push(cur);
    }
  }

  private round = (H: number): RoundLog => ({
    ride: new Int32Array(H * 4),
    rideAt: new Int32Array(H).fill(NEVER),
    ready: new Int32Array(H).fill(NEVER),
    walkedFrom: new Int32Array(H).fill(-1),
  });

  /** Best arrival for each number of rides, leaving the last one on foot. */
  arrivals(egress: Access): { rides: number; time: number; hub: number }[] {
    const out: { rides: number; time: number; hub: number }[] = [];
    let limit = NEVER;
    for (let r = 1; r < this.rounds.length; r++) {
      let time = limit, hub = -1;
      // Only ride arrivals: the walk out is the egress itself.
      for (const [h, s] of egress) {
        const t = this.rounds[r].rideAt[h] + s;
        if (t < time) { time = t; hub = h; }
      }
      if (hub >= 0) { out.push({ rides: r, time, hub }); limit = time; }
    }
    return out;
  }

  /** The steps that reached `hub` with `rides` vehicles, and the hub first walked to. */
  trace(hub: number, rides: number): { first: number; steps: (RideStep | WalkStep)[] } {
    const steps: (RideStep | WalkStep)[] = [];
    let h = hub;
    for (let r = rides; r > 0; r--) {
      const log = this.rounds[r];
      const from = r === rides ? -1 : log.walkedFrom[h];
      if (from !== -1) {
        steps.unshift({ kind: 'walk', from, to: h, seconds: log.ready[h] - log.rideAt[from] });
        h = from;
      }
      const [line, trip, board, alight] = log.ride.subarray(h * 4, h * 4 + 4);
      steps.unshift({ kind: 'ride', line, trip, board, alight });
      h = this.win.lines[line].hubs[board];
    }
    return { first: h, steps };
  }
}
