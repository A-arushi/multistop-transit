import type { Itinerary, PlanResult, Segment, Trip, TripRequest } from './types.ts';

export const MAX_STOPS = 8;

interface Arrival { time: number; changes: number }
/** Place 0 is the start and place i+1 is stop i. Times are epoch seconds. */
export interface TimedRouter {
  arrivals(from: number, depart: number): Arrival[][];
  itinerary(from: number, to: number, depart: number, pick: Arrival): Itinerary;
}

export class NoRouteError extends Error {}

/** A partial trip: everything in `mask` visited, now free to leave `at`. */
interface Label {
  at: number;
  free: number;
  changes: number;
  pick?: Arrival;
  prev?: Label;
}
/** Partial trips kept per (visited, at); more only matters for rare time/change ties. */
const KEEP = 3;

/**
 * Best way through the stops. Because trips can only get earlier by leaving
 * earlier, it is enough to keep the best partial trips for each set of visited
 * stops and current place, rather than trying every order separately.
 */
function solve(req: TripRequest, router: TimedRouter, fixed: boolean): Label | undefined {
  const n = req.stops.length;
  const all = (1 << n) - 1;
  const score = (l: Label) => l.free + req.changePenalty * l.changes;
  const states = new Map<number, Label[]>();
  const add = (key: number, l: Label) => {
    const list = states.get(key) ?? [];
    if (list.some((x) => x.free <= l.free && x.changes <= l.changes)) return;
    const kept = list.filter((x) => !(l.free <= x.free && l.changes <= x.changes));
    kept.push(l);
    kept.sort((a, b) => score(a) - score(b));
    states.set(key, kept.slice(0, KEEP));
  };
  let best: Label | undefined;
  const finish = (l: Label) => { if (!best || score(l) < score(best)) best = l; };

  states.set(0, [{ at: 0, free: req.depart / 1000, changes: 0 }]);
  for (let mask = 0; mask <= all; mask++) {
    for (let at = 0; at <= n; at++) {
      for (const label of states.get(mask * 16 + at) ?? []) {
        if (mask === all && req.end !== 'return') { finish(label); continue; }
        const options = router.arrivals(at, label.free);
        if (mask === all) {
          for (const pick of options[0]) {
            finish({ at: 0, free: pick.time, changes: label.changes + pick.changes, pick, prev: label });
          }
          continue;
        }
        for (let i = 0; i < n; i++) {
          if (mask & (1 << i)) continue;
          if (fixed && mask !== (1 << i) - 1) continue;
          const next = mask | (1 << i);
          if (req.end === 'last' && i === n - 1 && next !== all) continue;
          // The stay at the final stop comes after arriving, so it never affects the choice.
          const final = next === all && req.end !== 'return';
          const stay = final ? 0 : req.stops[i].dwellMin * 60;
          for (const pick of options[i + 1]) {
            add(next * 16 + i + 1, { at: i + 1, free: pick.time + stay, changes: label.changes + pick.changes, pick, prev: label });
          }
        }
      }
    }
  }
  return best;
}

function expand(req: TripRequest, router: TimedRouter, end: Label): Trip {
  const chain: Label[] = [];
  for (let l: Label | undefined = end; l; l = l.prev) chain.unshift(l);
  const place = (i: number) => (i === 0 ? req.start : req.stops[i - 1].place);
  const segments = chain.slice(1).map((l, k): Segment => {
    const prev = chain[k];
    return {
      from: prev.at - 1, to: l.at - 1, fromPlace: place(prev.at), toPlace: place(l.at),
      readyAt: prev.free * 1000,
      itinerary: router.itinerary(prev.at, l.at, prev.free, l.pick!),
      dwellMin: l.at === 0 ? 0 : req.stops[l.at - 1].dwellMin,
    };
  });
  return {
    order: segments.filter((s) => s.to >= 0).map((s) => s.to),
    segments,
    depart: req.depart,
    arrive: segments[segments.length - 1].itinerary.end,
    changes: end.changes,
  };
}

export function planTrip(req: TripRequest, router: TimedRouter): PlanResult {
  const entered = solve(req, router, true);
  if (!req.optimize) {
    if (!entered) throw new NoRouteError('There’s no MBTA service linking these stops in this order at that time.');
    return { best: expand(req, router, entered) };
  }
  const found = solve(req, router, false);
  if (!found) throw new NoRouteError('There’s no MBTA service linking all of these stops at that time.');
  const best = expand(req, router, found);
  const same = best.order.every((x, i) => x === i);
  return { best, asEntered: entered && !same ? expand(req, router, entered) : undefined };
}
