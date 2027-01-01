import { describe, expect, it } from 'vitest';
import { planTrip, type TimedRouter } from './optimizer';
import { zonedTime } from './format';
import type { TripRequest } from './types';

const T0 = Date.parse('2027-01-04T14:00:00Z') / 1000;
const at = (x: number) => ({ name: `P${x}`, lat: x, lon: 0 });
const MIN = 60;

/** Travel time in minutes depends on the pair and the time of day. */
function fake(minutes: (from: number, to: number, clock: number) => number | [number, number][]): TimedRouter & { n: number } {
  const options = (from: number, to: number, depart: number) => {
    const m = minutes(from, to, (depart - T0) / MIN);
    return (Array.isArray(m) ? m : [[m, 0]])
      .filter(([t]) => Number.isFinite(t))
      .map(([t, changes]) => ({ time: depart + t * MIN, changes }));
  };
  return {
    n: 0,
    arrivals: (from, depart) => Array.from({ length: 9 }, (_, to) => options(from, to, depart)),
    itinerary: (_f, _t, depart, pick) => ({ start: depart * 1000, end: pick.time * 1000, changes: pick.changes, legs: [] }),
  };
}
const request = (n: number, over: Partial<TripRequest> = {}): TripRequest => ({
  start: at(0), stops: Array.from({ length: n }, (_, i) => ({ place: at(i + 1), dwellMin: 10 })),
  end: 'any', optimize: true, changePenalty: 0, depart: T0 * 1000, ...over,
});
const perms = (a: number[]): number[][] =>
  a.length ? a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])) : [[]];

describe('planTrip', () => {
  it.each(['any', 'last', 'return'] as const)('matches trying every order, with times that change during the day (%s)', (end) => {
    // Waits for the next departure, so travel time depends on the clock but leaving earlier never arrives later.
    const travel = (a: number, b: number, clock: number) => {
      const every = 5 + ((a * 7 + b * 3) % 11), ride = 4 + ((a * 13 + b * 17 + a * b) % 23);
      return Math.ceil(clock / every) * every - clock + ride;
    };
    const n = 5;
    const arrive = (order: number[]) => {
      let clock = 0, here = 0;
      order.forEach((i, k) => {
        clock += travel(here, i + 1, clock) + (k < n - 1 || end === 'return' ? 10 : 0);
        here = i + 1;
      });
      return end === 'return' ? clock + travel(here, 0, clock) : clock;
    };
    const orders = perms([0, 1, 2, 3, 4]).filter((o) => end !== 'last' || o[n - 1] === n - 1);
    const best = Math.min(...orders.map(arrive));
    const r = planTrip(request(n, { end }), fake(travel));
    expect((r.best.arrive / 1000 - T0) / MIN).toBe(best);
    expect(arrive(r.best.order)).toBe(best);
  });

  it('keeps the entered order when asked', () => {
    const r = planTrip(request(3, { optimize: false }), fake((a, b) => 10 * Math.abs(a - b) + (b === 1 ? 50 : 0)));
    expect(r.best.order).toEqual([0, 1, 2]);
    expect(r.asEntered).toBeUndefined();
  });

  it('accepts a slower ride to avoid changes only when they are weighted', () => {
    const r = fake(() => [[30, 0], [25, 2]]);
    expect(planTrip(request(1, { changePenalty: 60 }), r).best.changes).toBe(2);
    expect(planTrip(request(1, { changePenalty: 300 }), r).best.changes).toBe(0);
  });

  it('reports stops that cannot be linked', () => {
    expect(() => planTrip(request(2), fake((_, b) => (b === 2 ? Infinity : 5)))).toThrow('no MBTA service');
  });
});

it('reads typed times as Boston time, across DST', () => {
  expect(zonedTime('2027-01-04T09:00', 'America/New_York').toISOString()).toBe('2027-01-04T14:00:00.000Z');
  expect(zonedTime('2027-07-04T09:00', 'America/New_York').toISOString()).toBe('2027-07-04T13:00:00.000Z');
  expect(zonedTime('2027-03-14T03:30', 'America/New_York').toISOString()).toBe('2027-03-14T07:30:00.000Z');
});
