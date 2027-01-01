/** Both sides of a search are reduced to the same short words. */
const SHORT: Record<string, string> = {
  street: 'st', saint: 'st', avenue: 'ave', av: 'ave', square: 'sq', road: 'rd', boulevard: 'blvd', center: 'ctr',
  centre: 'ctr', place: 'pl', drive: 'dr', highway: 'hwy', parkway: 'pkwy', court: 'ct', lane: 'ln', terrace: 'ter',
  mount: 'mt', massachusetts: 'mass', commonwealth: 'comm', first: '1st', second: '2nd', third: '3rd', fourth: '4th',
  fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th', and: '',
};
const words = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’.]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const short = (w: string) => SHORT[w] ?? w;

export const normalize = (s: string) => words(s).map(short).filter(Boolean).join(' ');

/** Query words; each lists the prefixes that satisfy it, so "harvard squ" still finds "sq". */
export function queryTokens(s: string): string[][] {
  const all = words(s);
  return all
    .map((w, i) => {
      const forms = new Set([short(w)]);
      if (i === all.length - 1 && w.length > 1) {
        forms.add(w);
        for (const [long, abbr] of Object.entries(SHORT)) if (long.startsWith(w)) forms.add(`${abbr} `);
      }
      return [...forms].filter((f) => f.trim());
    })
    .filter((f) => f.length);
}
