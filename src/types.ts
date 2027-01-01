import type { Coord } from './engine/geo.ts';

export interface Place {
  name: string;
  detail?: string;
  lat: number;
  lon: number;
}

export interface LegPlace {
  name: string;
  lat: number;
  lon: number;
}

export interface Leg {
  mode: string;
  from: LegPlace;
  to: LegPlace;
  /** Epoch milliseconds. */
  start: number;
  end: number;
  path: Coord[];
  /** Walks only. */
  meters?: number;
  /** Rides only. */
  route?: { name: string; color: string; text: string };
  headsign?: string;
  stops?: number;
}

export interface Itinerary {
  start: number;
  end: number;
  changes: number;
  legs: Leg[];
}

/** What happens after the last errand. */
export type EndMode = 'any' | 'last' | 'return';

export interface TripRequest {
  start: Place;
  stops: { place: Place; dwellMin: number }[];
  end: EndMode;
  optimize: boolean;
  /** Seconds of extra travel one change of vehicle is "worth". */
  changePenalty: number;
  /** Epoch milliseconds. */
  depart: number;
}

export interface Segment {
  /** Index into TripRequest.stops, or -1 for the start. */
  from: number;
  to: number;
  fromPlace: Place;
  toPlace: Place;
  /** When the traveller is free to set off. */
  readyAt: number;
  itinerary: Itinerary;
  dwellMin: number;
}

export interface Trip {
  order: number[];
  segments: Segment[];
  depart: number;
  arrive: number;
  changes: number;
}

export interface PlanResult {
  best: Trip;
  /** The trip in the order typed, when it differs from the best one. */
  asEntered?: Trip;
}
