import { meters, project, M_LAT, M_LON, type Coord } from './geo.ts';
import { offsets, unpack } from './pack.ts';

export const WALK_SPEED = 1.25; // m/s
/** Used where there is no street network: straight line, stretched. */
const DETOUR = 1.35;
const CELL = 0.0015;

interface Seed { node: number; cost: number; }
/** A place attached to the street network. Costs are in metres. */
export interface Anchor {
  lat: number;
  lon: number;
  edges: { edge: number; t: number; off: number }[];
}

export interface Reach {
  /** Walking metres to an anchor, Infinity if beyond the limit. */
  to(target: Anchor): number;
  path(target: Anchor): Coord[];
}

export class WalkGraph {
  lat: Float64Array;
  lon: Float64Array;
  private a: Int32Array;
  private b: Int32Array;
  private len: Float32Array;
  private adjStart: Int32Array;
  private adjNode: Int32Array;
  private adjLen: Float32Array;
  private grid = new Map<number, number[]>();
  private bounds: { s: number; n: number; w: number; e: number };

  constructor(bytes: Uint8Array) {
    const { meta, col } = unpack<{ bounds: { s: number; n: number; w: number; e: number } }>(bytes);
    this.bounds = meta.bounds;
    const n = col.lat.length, m = col.to.length;
    this.lat = Float64Array.from(col.lat, (x) => x / 1e5);
    this.lon = Float64Array.from(col.lon, (x) => x / 1e5);
    this.a = new Int32Array(m);
    this.b = col.to;
    this.len = new Float32Array(m);
    const start = offsets(col.degree);
    const deg = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      for (let e = start[i]; e < start[i + 1]; e++) {
        const j = this.b[e];
        this.a[e] = i;
        this.len[e] = meters(this.lat[i], this.lon[i], this.lat[j], this.lon[j]);
        deg[i]++; deg[j]++;
        this.index(e);
      }
    }
    this.adjStart = offsets(deg);
    this.adjNode = new Int32Array(2 * m);
    this.adjLen = new Float32Array(2 * m);
    const at = this.adjStart.slice();
    for (let e = 0; e < m; e++) {
      const i = this.a[e], j = this.b[e];
      this.adjNode[at[i]] = j; this.adjLen[at[i]++] = this.len[e];
      this.adjNode[at[j]] = i; this.adjLen[at[j]++] = this.len[e];
    }
  }

  private cell = (lat: number, lon: number) => Math.floor((lat - 41) / CELL) * 100_000 + Math.floor((lon + 73) / CELL);

  private index(e: number) {
    const i = this.a[e], j = this.b[e];
    const s = Math.min(this.lat[i], this.lat[j]), n = Math.max(this.lat[i], this.lat[j]);
    const w = Math.min(this.lon[i], this.lon[j]), x = Math.max(this.lon[i], this.lon[j]);
    for (let la = Math.floor((s - 41) / CELL); la <= Math.floor((n - 41) / CELL); la++) {
      for (let lo = Math.floor((w + 73) / CELL); lo <= Math.floor((x + 73) / CELL); lo++) {
        const key = la * 100_000 + lo;
        const list = this.grid.get(key);
        if (list) list.push(e); else this.grid.set(key, [e]);
      }
    }
  }

  covers(lat: number, lon: number) {
    const b = this.bounds;
    return lat > b.s && lat < b.n && lon > b.w && lon < b.e;
  }

  /**
   * Attach a point to the street network. With `slack`, attach to every street
   * that is nearly as close, so a building can be left from any side.
   */
  anchor(lat: number, lon: number, slack = 0): Anchor {
    const found = new Map<number, { t: number; d: number }>();
    if (this.covers(lat, lon)) {
      for (let ring = 0; ring <= 4; ring++) {
        for (let y = -ring; y <= ring; y++) for (let x = -ring; x <= ring; x++) {
          if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue;
          for (const e of this.grid.get(this.cell(lat + y * CELL, lon + x * CELL)) ?? []) {
            if (found.has(e)) continue;
            const i = this.a[e], j = this.b[e];
            found.set(e, project(lat, lon, this.lat[i], this.lon[i], this.lat[j], this.lon[j]));
          }
        }
        let near = Infinity;
        for (const p of found.values()) near = Math.min(near, p.d);
        // Everything within `ring` whole cells has now been seen.
        if (near + slack <= ring * CELL * M_LON) break;
      }
    }
    const sorted = [...found].sort((p, q) => p[1].d - q[1].d);
    const limit = sorted.length ? sorted[0][1].d + slack : 0;
    const edges = sorted
      .filter(([, p], i) => i === 0 || (slack > 0 && p.d <= limit))
      .slice(0, 24)
      .map(([edge, p]) => ({ edge, t: p.t, off: p.d }));
    return { lat, lon, edges };
  }

  /** Everything within `limit` metres on foot. */
  from(origin: Anchor, limit: number): Reach {
    const dist = new Map<number, number>();
    const parent = new Map<number, number>();
    const heap: Seed[] = [];
    const push = (node: number, cost: number, via: number) => {
      if (cost > limit || cost >= (dist.get(node) ?? Infinity)) return;
      dist.set(node, cost);
      parent.set(node, via);
      let i = heap.length;
      heap.push({ node, cost });
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].cost <= cost) break;
        heap[i] = heap[p];
        i = p;
      }
      heap[i] = { node, cost };
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1].cost < heap[c].cost) c++;
          if (heap[c].cost >= last.cost) break;
          heap[i] = heap[c];
          i = c;
        }
        heap[i] = last;
      }
      return top;
    };
    for (const s of origin.edges) {
      push(this.a[s.edge], s.off + s.t * this.len[s.edge], -1);
      push(this.b[s.edge], s.off + (1 - s.t) * this.len[s.edge], -1);
    }
    while (heap.length) {
      const { node, cost } = pop();
      if (cost > dist.get(node)!) continue;
      for (let k = this.adjStart[node]; k < this.adjStart[node + 1]; k++) {
        push(this.adjNode[k], cost + this.adjLen[k], node);
      }
    }

    const best = (target: Anchor): { d: number; node: number } => {
      if (!origin.edges.length || !target.edges.length) {
        const d = meters(origin.lat, origin.lon, target.lat, target.lon) * DETOUR;
        return { d: d <= limit ? d : Infinity, node: -1 };
      }
      let d = Infinity, node = -1;
      for (const s of target.edges) {
        const viaA = (dist.get(this.a[s.edge]) ?? Infinity) + s.t * this.len[s.edge] + s.off;
        const viaB = (dist.get(this.b[s.edge]) ?? Infinity) + (1 - s.t) * this.len[s.edge] + s.off;
        if (viaA < d) { d = viaA; node = this.a[s.edge]; }
        if (viaB < d) { d = viaB; node = this.b[s.edge]; }
        for (const o of origin.edges) {
          if (o.edge !== s.edge) continue;
          const along = o.off + Math.abs(o.t - s.t) * this.len[s.edge] + s.off;
          if (along < d) { d = along; node = -1; }
        }
      }
      return { d: d <= limit ? d : Infinity, node };
    };
    return {
      to: (target) => best(target).d,
      path: (target) => {
        const out: Coord[] = [[target.lat, target.lon]];
        for (let n = best(target).node; n !== -1; n = parent.get(n)!) out.push([this.lat[n], this.lon[n]]);
        out.push([origin.lat, origin.lon]);
        return out.reverse();
      },
    };
  }
}

export const nearby = (aLat: number, aLon: number, bLat: number, bLon: number, m: number) =>
  Math.abs(aLat - bLat) * M_LAT <= m && Math.abs(aLon - bLon) * M_LON <= m;
