import { Fragment } from 'react';
import { clock, day, duration, routeColors } from './format';
import { REGION } from './region';
import type { Leg, PlanResult, Segment, Trip } from './types';

const MODE: Record<string, string> = {
  BUS: 'Bus', TRAM: 'Trolley', SUBWAY: 'Subway', FERRY: 'Ferry', REGIONAL_RAIL: 'Commuter rail',
};

const tz = REGION.tz;
const meters = (m: number) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

const mapsLink = (s: Segment) =>
  `https://www.google.com/maps/dir/?${new URLSearchParams({
    api: '1',
    origin: `${s.fromPlace.lat},${s.fromPlace.lon}`,
    destination: `${s.toPlace.lat},${s.toPlace.lon}`,
    travelmode: 'transit',
  })}`;

function Ride({ leg }: { leg: Leg }) {
  const { bg, fg } = routeColors(leg.route!.color);
  return (
    <li className="ride" style={{ '--route': bg } as React.CSSProperties}>
      <p><time>{clock(leg.start, tz)}</time> {leg.from.name}</p>
      <p className="service">
        <b className="badge" style={{ background: bg, color: fg }}>{leg.route!.name}</b>
        <span>
          {MODE[leg.mode]} towards {leg.headsign}
          <small> {duration((leg.end - leg.start) / 1000)}, {leg.stops} {leg.stops === 1 ? 'stop' : 'stops'}</small>
        </span>
      </p>
      <p><time>{clock(leg.end, tz)}</time> {leg.to.name}</p>
    </li>
  );
}

function SegmentView({ s }: { s: Segment }) {
  const { start, legs } = s.itinerary;
  const wait = (start - s.readyAt) / 1000;
  return (
    <ol className="legs">
      {wait >= 120 && <li className="minor">Spare time: {duration(wait)} before leaving at {clock(start, tz)}</li>}
      {legs.map((leg, i) => {
        if (leg.route) {
          return (
            <Fragment key={i}>
              {legs[i - 1]?.route && <li className="minor">Change here</li>}
              <Ride leg={leg} />
            </Fragment>
          );
        }
        const seconds = (leg.end - leg.start) / 1000;
        return seconds >= 30 && (
          <li key={i} className="walk">
            {i > 0 && i < legs.length - 1 ? 'Change, walk ' : 'Walk '}
            {duration(Math.max(60, seconds))}
            <small> {meters(leg.meters ?? 0)}</small>
          </li>
        );
      })}
      <li className="minor">
        <a href={mapsLink(s)} target="_blank" rel="noreferrer">Open this part in Google Maps</a>
      </li>
    </ol>
  );
}

const elapsed = (t: Trip) => (t.arrive - t.depart) / 1000;

function comparison({ best, asEntered }: PlanResult): string {
  if (!asEntered) return '';
  const saved = elapsed(asEntered) - elapsed(best);
  const changes = asEntered.changes - best.changes;
  if (saved >= 60) return `${duration(saved)} faster than the order you entered`;
  if (changes > 0) return `${changes} fewer ${changes === 1 ? 'change' : 'changes'} than the order you entered`;
  return '';
}

export default function TripView({ result }: { result: PlanResult }) {
  const { best } = result;
  const compare = comparison(result);
  const startDay = day(best.depart, tz);
  const endDay = day(best.arrive, tz);
  return (
    <section className="trip" aria-label="Your trip">
      <header>
        <h2>{duration(elapsed(best))}</h2>
        <p>
          {startDay}, {clock(best.depart, tz)} to {endDay !== startDay && `${endDay}, `}{clock(best.arrive, tz)}
          {', '}{best.changes} {best.changes === 1 ? 'change' : 'changes'}
        </p>
        {compare && <p className="saving">{compare}</p>}
      </header>
      <p className="note">Scheduled times. Check <a href="https://www.mbta.com/alerts">MBTA alerts</a> for delays before you go.</p>
      <div className="line">
        <h3><span className="node">A</span>{best.segments[0].fromPlace.name}</h3>
        {best.segments.map((s, i) => (
          <Fragment key={i}>
            <SegmentView s={s} />
            <h3>
              <span className="node">{s.to === -1 ? 'A' : i + 1}</span>
              <span>
                {s.toPlace.name}
                <small>
                  Arrive {clock(s.itinerary.end, tz)}
                  {s.dwellMin > 0 && `, stay ${duration(s.dwellMin * 60)}`}
                </small>
              </span>
            </h3>
          </Fragment>
        ))}
      </div>
    </section>
  );
}
