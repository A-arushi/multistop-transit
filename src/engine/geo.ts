export type Coord = [lat: number, lon: number];

const RAD = Math.PI / 180;
export const M_LAT = 111_320;
export const M_LON = M_LAT * Math.cos(42.35 * RAD);

/** Flat-earth metres: accurate to well under 1% at city scale here. */
export const meters = (aLat: number, aLon: number, bLat: number, bLon: number) =>
  Math.hypot((aLat - bLat) * M_LAT, (aLon - bLon) * M_LON);

/** Closest point to p on segment ab, as a fraction along it and a distance. */
export function project(lat: number, lon: number, aLat: number, aLon: number, bLat: number, bLon: number) {
  const dx = (bLon - aLon) * M_LON, dy = (bLat - aLat) * M_LAT;
  const px = (lon - aLon) * M_LON, py = (lat - aLat) * M_LAT;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
  return { t, d: Math.hypot(px - t * dx, py - t * dy) };
}

/** Douglas-Peucker; returns the indexes to keep. */
export function simplify(pts: Coord[], tolerance: number): number[] {
  const keep = new Set([0, pts.length - 1]);
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const { d } = project(...pts[i], ...pts[a], ...pts[b]);
      if (d > worst) { worst = d; at = i; }
    }
    if (at > 0) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return [...keep].sort((x, y) => x - y);
}
