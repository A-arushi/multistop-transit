import type { Coverage, Reply } from './engine/worker.ts';
import type { PlanResult, TripRequest } from './types.ts';

// The worker's name carries the page address, so data loads from any base path.
const worker = new Worker(new URL('./engine/worker.ts', import.meta.url), { type: 'module', name: document.baseURI });
const waiting = new Map<number, { resolve: (r: PlanResult) => void; reject: (e: Error) => void }>();
let nextId = 1;
let announce: (c: Coverage) => void;
export const coverage = new Promise<Coverage>((resolve) => (announce = resolve));

worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if (data.type === 'ready') return announce(data.coverage);
  const job = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.type === 'result') job?.resolve(data.result);
  else job?.reject(new Error(data.message));
};
worker.onerror = () => {
  for (const job of waiting.values()) job.reject(new Error('Planning failed unexpectedly. Reload the page and try again.'));
  waiting.clear();
};

export const plan = (req: TripRequest) =>
  new Promise<PlanResult>((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, req });
  });
