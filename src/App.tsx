import { useEffect, useMemo, useRef, useState } from 'react';
import { zonedTime } from './format';
import { MAX_STOPS } from './optimizer';
import { searchPlaces } from './api';
import { coverage, plan } from './planner';
import { CONTACT_URL, REGION, inRegion } from './region';
import PlaceInput from './PlaceInput';
import TripMap from './TripMap';
import TripView from './TripView';
import type { Coverage } from './engine/worker';
import type { EndMode, Place, PlanResult } from './types';

interface Stop {
  id: number;
  place: Place | null;
  /** Typed but not yet matched to a place. */
  text: string;
  dwell: number;
}
interface Form {
  start: Place | null;
  startText: string;
  stops: Stop[];
  end: EndMode;
  optimize: boolean;
  penalty: number;
  /** Local wall-clock time at the start, or '' for now. */
  depart: string;
}

let nextId = 1;
const stop = (place: Place | null = null, dwell = 30): Stop => ({ id: nextId++, place, text: '', dwell });
const blank = (): Form => ({
  start: null, startText: '', stops: [stop(), stop()], end: 'any', optimize: true, penalty: 300, depart: '',
});

const example = (): Form => ({
  ...blank(),
  start: { name: 'Harvard Square', detail: 'Cambridge', lat: 42.3734, lon: -71.119 },
  stops: [
    stop({ name: 'Faneuil Hall', detail: 'Boston', lat: 42.36, lon: -71.0562 }, 45),
    stop({ name: 'MIT, 77 Massachusetts Ave', detail: 'Cambridge', lat: 42.3592, lon: -71.0935 }, 30),
    stop({ name: 'Museum of Science', detail: 'Boston', lat: 42.3677, lon: -71.071 }, 90),
    stop({ name: 'Museum of Fine Arts', detail: 'Boston', lat: 42.3394, lon: -71.094 }, 90),
  ],
});

/** The whole form lives in the link's #fragment, which is never sent to a server. */
function fromHash(): Form | null {
  try {
    const f = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    const ok = (p: unknown): p is Place => {
      const q = p as Place | null;
      return !!q && typeof q.name === 'string' && Number.isFinite(q.lat) && Number.isFinite(q.lon) && inRegion(q);
    };
    if (!Array.isArray(f.stops)) return null;
    return {
      start: ok(f.start) ? f.start : null,
      startText: '',
      stops: f.stops.slice(0, MAX_STOPS).map((s: Stop) => stop(ok(s.place) ? s.place : null, Number(s.dwell) || 0)),
      end: ['any', 'last', 'return'].includes(f.end) ? f.end : 'any',
      optimize: f.optimize !== false,
      penalty: Number.isFinite(f.penalty) ? f.penalty : 300,
      depart: /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(f.depart) ? f.depart : '',
    };
  } catch {
    return null;
  }
}

const localNow = () => {
  const d = new Date();
  return new Intl.DateTimeFormat('sv-SE', { timeZone: REGION.tz, dateStyle: 'short', timeStyle: 'short' }).format(d).replace(' ', 'T');
};

export default function App() {
  const [form, setForm] = useState<Form>(() => fromHash() ?? blank());
  const [result, setResult] = useState<PlanResult | null>(null);
  const [planning, setPlanning] = useState(false);
  const [feed, setFeed] = useState<Coverage | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(localNow);
  const [shareNote, setShareNote] = useState('');
  /** Bumped by every edit or plan, so late answers are ignored. */
  const current = useRef(0);

  // Any edit makes the shown trip out of date, so drop it.
  const edit = (patch: Partial<Form>) => {
    current.current++;
    setPlanning(false);
    setResult(null);
    setError('');
    setShareNote('');
    setForm((f) => ({ ...f, ...patch }));
  };
  const editStop = (id: number, patch: Partial<Stop>) =>
    edit({ stops: form.stops.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const move = (i: number, by: number) => {
    const stops = [...form.stops];
    [stops[i], stops[i + by]] = [stops[i + by], stops[i]];
    edit({ stops });
  };

  const movePin = (i: number, lat: number, lon: number) => {
    const at = (p: Place | null) => p && { ...p, lat, lon };
    if (i === -1) edit({ start: at(form.start) });
    else edit({ stops: form.stops.map((s, j) => (j === i ? { ...s, place: at(s.place) } : s)) });
  };

  useEffect(() => void coverage.then(setFeed), []);
  // While leaving now, the shown time follows the clock, but not under someone's typing.
  useEffect(() => {
    const timer = setInterval(() => {
      if ((document.activeElement as HTMLInputElement | null)?.type !== 'datetime-local') setNow(localNow());
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  async function submit() {
    // Anything typed but not picked becomes its best match, shown in the form.
    const before = ++current.current;
    const resolve = async (place: Place | null, text: string) =>
      place ?? (text.trim() ? ((await searchPlaces(text, near).catch(() => []))[0] ?? null) : null);
    const start = await resolve(form.start, form.startText);
    const all = await Promise.all(form.stops.map(async (s) => ({ ...s, place: await resolve(s.place, s.text) })));
    if (before !== current.current) return;
    const lost = [{ place: start, text: form.startText }, ...all].find((s) => !s.place && s.text.trim());
    if (lost) return setError(`Couldn’t find “${lost.text.trim()}”. Check the spelling, or try a street address.`);
    const filled = all.filter((s): s is Stop & { place: Place } => !!s.place).map((s) => ({ ...s, text: '' }));
    if (!start) return setError('Enter a starting point.');
    if (!filled.length) return setError('Enter at least one stop.');
    // Blank rows go too, so the trip's stop numbers line up with the form and map.
    setForm((f) => ({ ...f, start, startText: '', stops: filled }));

    const run = ++current.current;
    setError('');
    setResult(null);
    setPlanning(true);
    const depart = form.depart ? zonedTime(form.depart, REGION.tz).getTime() : Math.ceil(Date.now() / 60_000) * 60_000;
    try {
      const planned = await plan({
        start,
        stops: filled.map((s) => ({ place: s.place, dwellMin: s.dwell })),
        end: form.end,
        optimize: form.optimize,
        changePenalty: form.penalty,
        depart,
      });
      if (run === current.current) setResult(planned);
    } catch (e) {
      if (run === current.current) setError((e as Error).message);
    }
    if (run === current.current) setPlanning(false);
  }

  function locate() {
    if (!navigator.geolocation) return setError('This browser can’t share your location.');
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude: lat, longitude: lon } }) => {
        if (inRegion({ lat, lon })) edit({ start: { name: 'My location', lat, lon }, startText: '' });
        else setError('You’re outside the area the MBTA serves. Type a starting point instead.');
      },
      () => setError('Your location isn’t available. Type a starting point instead.'),
    );
  }

  async function share() {
    const { startText: _, ...rest } = form;
    const data = { ...rest, stops: form.stops.map(({ place, dwell }) => ({ place, dwell })) };
    history.replaceState(null, '', `#${encodeURIComponent(JSON.stringify(data))}`);
    try {
      await navigator.clipboard.writeText(location.href);
      setShareNote('Link copied');
    } catch {
      setShareNote('Link is in the address bar');
    }
  }

  const places = useMemo(() => form.stops.map((s) => s.place), [form.stops]);
  const near = form.start ?? places.find(Boolean) ?? REGION.center;
  const empty = !form.start && !form.startText && !form.stops.some((s) => s.place || s.text);

  return (
    <div className="app">
      <main>
        <h1>Multi-stop transit planner</h1>
        <p className="intro">Add the places you need to go. You’ll get the best order to visit them by T, bus and commuter rail around Boston and Cambridge.</p>

        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="row">
            <span className="node">A</span>
            <PlaceInput label="Starting point" placeholder="Start from" value={form.start} text={form.startText} near={near}
              onChange={(start, startText) => edit({ start, startText })} />
            <button type="button" className="quiet" onClick={locate}>Use my location</button>
          </div>

          <ol className="stops">
            {form.stops.map((s, i) => (
              <li key={s.id} className="row">
                <span className="node" aria-hidden="true" />
                <PlaceInput label={`Stop ${i + 1}`} placeholder="Add a stop" value={s.place} text={s.text} near={near}
                  onChange={(place, text) => editStop(s.id, { place, text })} />
                <label className="dwell">
                  Time spent here
                  <input type="number" min={0} max={1440} step={5} value={s.dwell}
                    aria-label={`Minutes spent at stop ${i + 1}`}
                    onChange={(e) => editStop(s.id, { dwell: Math.max(0, Math.min(1440, e.target.valueAsNumber || 0)) })} />
                  minutes
                </label>
                <span className="tools">
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move stop ${i + 1} up`}>↑</button>
                  <button type="button" disabled={i === form.stops.length - 1} onClick={() => move(i, 1)} aria-label={`Move stop ${i + 1} down`}>↓</button>
                  <button type="button" disabled={form.stops.length === 1} aria-label={`Remove stop ${i + 1}`}
                    onClick={() => edit({ stops: form.stops.filter((x) => x.id !== s.id) })}>×</button>
                </span>
              </li>
            ))}
          </ol>
          <div className="under">
            {form.stops.length < MAX_STOPS
              ? <button type="button" className="quiet" onClick={() => edit({ stops: [...form.stops, stop()] })}>Add stop</button>
              : <span className="note">{MAX_STOPS} stops is the maximum.</span>}
            {empty && <button type="button" className="quiet" onClick={() => edit(example())}>Try an example</button>}
          </div>

          {!empty && (
            <p className="note hint">Large place, like a park or museum? Drag its pin to the entrance you’ll use for better routes.</p>
          )}

          <div className="options">
            <label>Leave at
              <span className="time">
                <input type="datetime-local" value={form.depart || now} onChange={(e) => edit({ depart: e.target.value })} />
                <button type="button" className="quiet" onClick={() => { setNow(localNow()); edit({ depart: '' }); }}>Leave now</button>
              </span>
              <small>{form.depart ? 'Boston time' : 'Leaving now (Boston time)'}</small>
            </label>
            <label>Finish
              <select value={form.end} onChange={(e) => edit({ end: e.target.value as EndMode })}>
                <option value="any">Wherever is quickest</option>
                <option value="last">At the last stop listed</option>
                <option value="return">Back at the start</option>
              </select>
            </label>
            <label>Prefer
              <select value={form.penalty} onChange={(e) => edit({ penalty: Number(e.target.value) })}>
                <option value={60}>Fastest trip</option>
                <option value={300}>A balance</option>
                <option value={900}>Fewer changes</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.optimize} onChange={(e) => edit({ optimize: e.target.checked })} />
              Find the best order
            </label>
          </div>

          <div className="submit">
            <button type="submit" className="primary" disabled={planning}>{planning ? 'Planning…' : 'Plan trip'}</button>
            {result && <button type="button" className="quiet" onClick={share}>Copy link</button>}
            <span role="status">{shareNote}</span>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </form>

        {result && <TripView result={result} />}

        <footer>
          <h2>Data and credits</h2>
          <ul>
            <li>
              Timetables, stops and routes: data provided by the Massachusetts Department of Transportation (MassDOT) and
              the MBTA, under the <a href="https://www.mbta.com/developers">MassDOT Developers License Agreement</a>.
              {feed && ` Published for dates up to ${feed.lastDate}.`}
            </li>
            <li>
              Map, places, addresses, and streets used for walking: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>,
              available under the <a href="https://opendatacommons.org/licenses/odbl/">Open Database License</a>.
            </li>
            <li>
              Place search: OpenStreetMap and MBTA data; for places not found there, <a href="https://transitous.org/">Transitous</a> and
              its <a href="https://transitous.org/sources/">data sources</a>.
            </li>
            <li>Software and fonts: <a href="licenses.txt">open-source licences</a>.</li>
          </ul>
          <p>
            An independent project, not affiliated with or endorsed by MassDOT or the MBTA. Trips are planned in your
            browser. Searches with no match in the site’s own data are sent to Transitous. <a href={CONTACT_URL}>Contact or report a problem</a>
          </p>
        </footer>
      </main>
      <TripMap start={form.start} stops={places} trip={result?.best} onMove={movePin} />
    </div>
  );
}
