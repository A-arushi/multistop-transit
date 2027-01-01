import type { Ask, Coverage, Reply } from './engine/worker.ts';
import type { Place, PlanResult, TripRequest } from './types.ts';

// The worker's name carries the page address, so data loads from any base path.
const worker = new Worker(new URL('./engine/worker.ts', import.meta.url), { type: 'module', name: document.baseURI });
const waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
let nextId = 1;
let announce: (c: Coverage) => void;
export const coverage = new Promise<Coverage>((resolve) => (announce = resolve));

worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if (data.type === 'ready') return announce(data.coverage);
  const job = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.type === 'error') job?.reject(new Error(data.message));
  else job?.resolve(data);
};
worker.onerror = () => {
  for (const job of waiting.values()) job.reject(new Error('Something went wrong. Reload the page and try again.'));
  waiting.clear();
};

type Question = Ask extends infer A ? (A extends unknown ? Omit<A, 'id'> : never) : never;
const ask = (question: Question) =>
  new Promise<Reply>((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...question });
  });

export const plan = async (req: TripRequest): Promise<PlanResult> => {
  const r = await ask({ req });
  if (r.type !== 'result') throw new Error('Unexpected reply');
  return r.result;
};
export const searchLocal = async (search: string, near: { lat: number; lon: number }): Promise<Place[]> => {
  const r = await ask({ search, near });
  return r.type === 'places' ? r.places : [];
};
