import { searchLocal } from './planner.ts';
import { inRegion } from './region.ts';
import type { Place } from './types.ts';

interface GeocodeMatch {
  type: string;
  name: string;
  lat: number;
  lon: number;
  houseNumber?: string;
  areas?: { name: string; default?: boolean }[];
}
type LatLon = { lat: number; lon: number };

/** Transitous place search, for places outside the built-in index. */
async function searchOnline(text: string, near: LatLon, signal?: AbortSignal): Promise<Place[]> {
  const query = new URLSearchParams({ text, place: `${near.lat},${near.lon}`, placeBias: '5' });
  const res = await fetch(`https://api.transitous.org/api/v1/geocode?${query}`, { signal });
  if (!res.ok) throw new Error(`Place search returned ${res.status}`);
  return ((await res.json()) as GeocodeMatch[]).filter(inRegion).slice(0, 5).map((m) => ({
    name: m.type === 'ADDRESS' && m.houseNumber && !m.name.includes(m.houseNumber) ? `${m.houseNumber} ${m.name}` : m.name,
    detail: [m.type === 'STOP' ? 'Stop' : '', m.areas?.find((a) => a.default)?.name].filter(Boolean).join(', '),
    lat: m.lat,
    lon: m.lon,
  }));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Matches from the built-in index straight away; if there are none, asks online
 * once typing pauses.
 */
export async function searchPlaces(text: string, near: LatLon, signal?: AbortSignal): Promise<Place[]> {
  const local = await searchLocal(text, near);
  if (local.length || text.trim().length < 4) return local;
  await pause(400);
  signal?.throwIfAborted();
  return searchOnline(text, near, signal);
}
