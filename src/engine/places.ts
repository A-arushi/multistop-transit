import type { Place } from '../types.ts';
import { meters } from './geo.ts';
import type { Network } from './network.ts';
import { offsets, unpack } from './pack.ts';
import { normalize, queryTokens } from './text.ts';

interface Meta { areas: string[]; streets: string[]; pois: [name: string, where: string, alt: string][] }
interface Entry { name: string; detail: string; lat: number; lon: number; rank: number; key: string; alts: string[]; text: string }

/** Search over local places, addresses and MBTA stops. No network needed. */
export class PlaceIndex {
  private entries: Entry[] = [];
  private streets: { name: string; area: string; text: string; from: number; to: number }[];
  private col: Record<string, Int32Array>;

  constructor(bytes: Uint8Array, net: Network) {
    const { meta, col } = unpack<Meta>(bytes);
    this.col = col;
    const add = (name: string, detail: string, lat: number, lon: number, rank: number, extra = '') => {
      const key = normalize(name);
      this.entries.push({ name, detail, lat, lon, rank, key, alts: extra.split(';').map(normalize).filter(Boolean), text: ` ${key} ${normalize(`${extra} ${detail}`)} ` });
    };
    meta.pois.forEach(([name, where, alt], i) =>
      add(name, [where, meta.areas[col.poiArea[i]]].filter(Boolean).join(', '), col.poiLat[i] / 1e5, col.poiLon[i] / 1e5, col.poiRank[i], alt));
    const station = (h: number) => net.col.hubAccess[h] > 0 || net.railHubs.has(h);
    net.meta.hubs.forEach((name, h) => {
      const door = net.doors[h][0];
      add(name, station(h) ? 'MBTA station' : 'Bus stop', door.lat, door.lon, station(h) ? 14 : -12);
    });
    const at = offsets(col.streetHouses);
    this.streets = meta.streets.map((name, i) => {
      const area = meta.areas[col.streetArea[i]];
      return { name, area, text: ` ${normalize(name)} ${normalize(area)} `, from: at[i], to: at[i + 1] };
    });
  }

  search(query: string, near: { lat: number; lon: number }, limit = 7): Place[] {
    const tokens = queryTokens(query);
    if (!tokens.length) return [];
    const key = normalize(query);
    const hits: (Place & { score: number })[] = [];
    const matches = (text: string, ts: string[][]) => ts.every((forms) => forms.some((f) => text.includes(` ${f}`)));
    const closeness = (lat: number, lon: number) => -Math.min(14, meters(lat, lon, near.lat, near.lon) / 900);

    for (const e of this.entries) {
      if (!matches(e.text, tokens)) continue;
      const fit = e.key === key || e.alts.includes(key) ? 40 : e.key.startsWith(key) ? 22 : matches(` ${e.key} `, tokens) ? 12 : 0;
      hits.push({ name: e.name, detail: e.detail, lat: e.lat, lon: e.lon,
        score: fit + e.rank - e.key.length * 0.25 + closeness(e.lat, e.lon) });
    }

    const number = /^\s*(\d+)[a-z]?\s+\S/i.exec(query);
    const rest = number ? tokens.slice(1) : tokens;
    const { houseNumber, houseLat, houseLon } = this.col;
    for (const s of this.streets) {
      if (!matches(s.text, rest)) continue;
      let i = (s.from + s.to) >> 1, score = normalize(s.name) === key ? 26 : 8;
      if (number) {
        // The exact house, or else the closest number on the same side.
        const want = +number[1];
        const gap = (k: number) => Math.abs(houseNumber[k] - want) + ((houseNumber[k] - want) % 2 ? 3 : 0);
        for (let k = s.from; k < s.to; k++) if (k === s.from || gap(k) < gap(i)) i = k;
        if (gap(i) > 60) continue;
        score = gap(i) ? 30 - gap(i) / 4 : 46;
      }
      const lat = houseLat[i] / 1e5, lon = houseLon[i] / 1e5;
      hits.push({ name: number ? `${houseNumber[i]} ${s.name}` : s.name, detail: s.area, lat, lon,
        score: score - s.name.length * 0.25 + closeness(lat, lon) });
    }

    hits.sort((a, b) => b.score - a.score);
    const out: Place[] = [];
    for (const { score: _, ...h } of hits) {
      if (out.some((o) => normalize(o.name) === normalize(h.name) && (o.detail === h.detail || meters(o.lat, o.lon, h.lat, h.lon) < 200))) continue;
      out.push(h);
      if (out.length === limit) break;
    }
    return out;
  }
}
