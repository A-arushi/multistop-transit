export const clock = (d: Date | number, tz?: string) =>
  new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(d));

export const day = (d: Date | number, tz?: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz }).format(new Date(d));

export function duration(seconds: number): string {
  const min = Math.round(seconds / 60);
  const h = Math.floor(min / 60);
  if (!h) return `${min} min`;
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** Interpret "YYYY-MM-DDTHH:mm" as wall-clock time in `tz`. */
export function zonedTime(local: string, tz?: string): Date {
  if (!tz) return new Date(local);
  const wanted = Date.parse(`${local}:00Z`);
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric',
      }).formatToParts(t).map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  // The second pass corrects for a clock change between the guess and the answer.
  const guess = wanted - offsetAt(wanted);
  return new Date(wanted - offsetAt(guess));
}

/** Badge colours, falling back to ink when a feed has none or uses white. */
export function routeColors(color?: string): { bg: string; fg: string } {
  const hex = color && /^[0-9a-f]{6}$/i.test(color) ? color : '142430';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (luma > 0.93) return { bg: '#142430', fg: '#fff' };
  return { bg: `#${hex}`, fg: luma > 0.6 ? '#142430' : '#fff' };
}
