import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { Network } from './network';
import { PlaceIndex } from './places';
import { WalkGraph } from './walk';

const file = (n: string) => gunzipSync(readFileSync(`public/data/${n}.bin`));
const index = new PlaceIndex(file('places'), new Network(file('network'), new WalkGraph(file('walk'))));
const top = (q: string) => {
  const p = index.search(q, { lat: 42.3655, lon: -71.09 })[0];
  return p && `${p.name}, ${p.detail}`;
};

it.each([
  ['mit', /^Massachusetts Institute of Technology/],
  ['MFA', /^Museum of Fine Arts/],
  ['Harvard', /^Harvard, MBTA station/],
  ['harvard squ', /^Harvard Square, .*Cambridge/],
  ['harvard square', /^Harvard Square, .*Cambridge/],
  ['trader joes cambridge', /^Trader Joe's, .*Cambridge/],
  ['boston common', /^Boston Common, /],
  ['south station', /^South Station, MBTA station/],
  ['newbury st', /^Newbury Street, Back Bay/],
  ['350 Third St Cambridge', /^350 Third Street, Cambridge/],
  ['77 mass ave cambridge', /^77 Massachusetts Avenue, Cambridge/],
  ['100 washington st dorchester', /^100 Washington Street, Dorchester/],
])('finds %s', (query, expected) => expect(top(query)).toMatch(expected));

it('offers nothing for nonsense', () => expect(index.search('zzqxv', { lat: 42.36, lon: -71.09 })).toEqual([]));
