/** Compact column storage: JSON header + delta/zigzag varints. Gzipped on disk. */
type Columns = Record<string, ArrayLike<number>>;

export function pack(meta: unknown, columns: Columns): Uint8Array {
  const body: number[] = [];
  const cols: [string, number][] = [];
  for (const [name, values] of Object.entries(columns)) {
    cols.push([name, values.length]);
    let prev = 0;
    for (let i = 0; i < values.length; i++) {
      const d = values[i] - prev;
      prev = values[i];
      let z = d >= 0 ? d * 2 : -d * 2 - 1;
      while (z > 127) {
        body.push((z % 128) | 128);
        z = Math.floor(z / 128);
      }
      body.push(z);
    }
  }
  const head = new TextEncoder().encode(JSON.stringify({ meta, cols }));
  const out = new Uint8Array(4 + head.length + body.length);
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  out.set(body, 4 + head.length);
  return out;
}

export function unpack<M>(bytes: Uint8Array): { meta: M; col: Record<string, Int32Array> } {
  const headLength = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  const { meta, cols } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headLength)));
  const col: Record<string, Int32Array> = {};
  let p = 4 + headLength;
  for (const [name, n] of cols as [string, number][]) {
    const a = new Int32Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      let z = 0, scale = 1, b: number;
      do {
        b = bytes[p++];
        z += (b & 127) * scale;
        scale *= 128;
      } while (b > 127);
      prev += z & 1 ? -(z + 1) / 2 : z / 2;
      a[i] = prev;
    }
    col[name] = a;
  }
  return { meta, col };
}

/** Turn group sizes into start offsets, with a final end offset. */
export function offsets(counts: ArrayLike<number>): Int32Array {
  const out = new Int32Array(counts.length + 1);
  for (let i = 0; i < counts.length; i++) out[i + 1] = out[i] + counts[i];
  return out;
}
