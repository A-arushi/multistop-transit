import { NoRouteError, planTrip } from '../optimizer.ts';
import type { Place, PlanResult, TripRequest } from '../types.ts';
import { Network } from './network.ts';
import { PlaceIndex } from './places.ts';
import { Router, Shapes } from './router.ts';
import { WalkGraph } from './walk.ts';

export interface Coverage { version: string; lastDate: string }
export type Reply =
  | { type: 'ready'; coverage: Coverage }
  | { type: 'result'; id: number; result: PlanResult }
  | { type: 'places'; id: number; places: Place[] }
  | { type: 'error'; id: number; message: string };

async function load(name: string): Promise<Uint8Array> {
  const res = await fetch(new URL(`data/${name}.bin`, self.name || self.location.href));
  if (!res.ok || !res.body) throw new Error('Timetables couldn’t be loaded. Reload the page to try again.');
  return new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

const ready = (async () => {
  const [walk, network, shapes] = await Promise.all(['walk', 'network', 'shapes'].map(load));
  const net = new Network(network, new WalkGraph(walk));
  postMessage({ type: 'ready', coverage: { version: net.meta.version, lastDate: net.lastDate } } satisfies Reply);
  return { net, shapes: new Shapes(shapes) };
})();
ready.catch(() => {}); // reported when a plan is asked for

const index = Promise.all([load('places'), ready]).then(([bytes, { net }]) => new PlaceIndex(bytes, net));
index.catch(() => {});

export type Ask = { id: number; req: TripRequest } | { id: number; search: string; near: { lat: number; lon: number } };

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  const { id } = data;
  try {
    if ('search' in data) {
      postMessage({ type: 'places', id, places: (await index).search(data.search, data.near) } satisfies Reply);
      return;
    }
    const { req } = data;
    const { net, shapes } = await ready;
    if (net.dateIndex(req.depart / 1000) < 0) {
      throw new Error(`The MBTA has published timetables from ${net.firstDate} to ${net.lastDate}. Choose a date in that range.`);
    }
    const places = [req.start, ...req.stops.map((s) => s.place)];
    const router = new Router(net, places, shapes);
    try {
      postMessage({ type: 'result', id, result: planTrip(req, router) } satisfies Reply);
    } catch (e) {
      const far = places.find((_, i) => router.isolated(i));
      throw e instanceof NoRouteError && far ? new Error(`${far.name} isn’t within walking distance of an MBTA stop.`) : e;
    }
  } catch (e) {
    const message = e instanceof TypeError ? 'Timetables couldn’t be loaded. Check your connection and reload the page.' : (e as Error).message;
    postMessage({ type: 'error', id, message } satisfies Reply);
  }
};
