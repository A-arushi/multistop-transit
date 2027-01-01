import { inRegion } from './region.ts';
import type { Place } from './types.ts';

interface GeocodeMatch {
  type: string;
  name: string;
  lat: number;
  lon: number;
  street?: string;
  houseNumber?: string;
  areas?: { name: string; adminLevel: number; default?: boolean }[];
}

/** Place search by Transitous. Only the typed text and a map position are sent. */
export async function searchPlaces(text: string, near: { lat: number; lon: number }, signal: AbortSignal): Promise<Place[]> {
  const query = new URLSearchParams({ text, place: `${near.lat},${near.lon}`, placeBias: '5' });
  const res = await fetch(`https://api.transitous.org/api/v1/geocode?${query}`, { signal }).catch((e) => {
    if (signal.aborted) throw e;
    return null;
  });
  if (!res?.ok) throw new Error('Place search is busy or can’t be reached. Try again in a moment.');
  return ((await res.json()) as GeocodeMatch[]).filter(inRegion).slice(0, 7).map((m) => {
    const local = m.areas?.find((a) => a.default)?.name;
    const street = m.type !== 'ADDRESS' && m.street ? [m.street, m.houseNumber].filter(Boolean).join(' ') : '';
    const name = m.type === 'ADDRESS' && m.houseNumber && !m.name.includes(m.houseNumber) ? `${m.houseNumber} ${m.name}` : m.name;
    const detail = [...new Set([m.type === 'STOP' ? 'Stop' : '', street, local])].filter(Boolean).join(', ');
    return { name, detail, lat: m.lat, lon: m.lon };
  });
}
