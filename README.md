# Multi-stop transit planner

Plan a public transport trip with up to 8 stops around Boston and Cambridge, visited in the best order.

**https://a-arushi.github.io/multistop-transit/**

## How it works

Everything runs in the browser; there is no server.

- `scripts/build-network.ts` turns the MBTA's published timetables (GTFS) into a file of about 0.3 MB.
- `scripts/build-walk.ts` turns OpenStreetMap streets and paths into a walking network, so routes cross rivers at bridges.
- `src/engine/raptor.ts` finds the earliest arrival at every stop for each number of changes (the RAPTOR algorithm).
- `src/optimizer.ts` searches all visiting orders against the real timetable, including the time spent at each stop.
  Each change of vehicle can count as extra minutes, depending on the "Prefer" setting.

## Develop

Needs Node 24 or later, `curl` and `unzip`.

    npm install
    npm run data    # download the latest MBTA timetables
    npm run dev
    npm test

Pushing to `main` deploys to GitHub Pages. The same workflow runs daily to pick up new timetables. GitHub pauses
scheduled workflows after 60 days without repository activity; re-enable it from the Actions tab.

To refresh the walking network, run this Overpass query, split into an east and a west half, and pass the results to
`node scripts/build-walk.ts west.json east.json`:

    [out:json][timeout:100][maxsize:700000000];
    way[highway][highway!~"^(motorway|motorway_link|construction|proposed|raceway|abandoned|razed|platform|bus_guideway|escape|no)$"]
      (42.22,-71.20,42.45,-71.09);   // east half: 42.22,-71.09,42.45,-70.98
    out tags geom qt;

The built-in place search comes from `node scripts/build-places.ts areas.json addr.csv poi.json air.json`, using these
queries over `42.22,-71.20,42.45,-70.98` (written `BOX`):

    areas: [out:json];(relation[boundary=administrative][admin_level=8](BOX);node[place~"^(suburb|quarter)$"][name](BOX););out geom;
    addr:  [out:csv(::lat,::lon,"addr:housenumber","addr:street","addr:city";false;"|")];nwr["addr:housenumber"]["addr:street"](BOX);out center qt;
    poi:   [out:json];(nwr[name][~"^(amenity|shop|tourism|leisure|office|healthcare|historic|craft|club|place|sport)$"~"."](BOX);nwr[name][building](BOX););out tags center qt;
    air:   [out:json];nwr[name][aeroway~"^(aerodrome|terminal)$"](BOX);out tags center;

## Limits

- Scheduled times only: no live delays or service alerts.
- MBTA services only. Massport shuttles, university shuttles and regional buses aren't included.
- Walking follows real streets inside Boston, Cambridge and nearby towns (42.22 to 42.45 N, 71.20 to 70.98 W).
  Elsewhere it is estimated from straight-line distance.
- Step-free access and opening hours aren't considered.

## Data and credits

- **Timetables, stops and routes:** data provided by the Massachusetts Department of Transportation (MassDOT) and the
  MBTA, under the [MassDOT Developers License Agreement](https://www.mbta.com/developers). This project is not
  affiliated with or endorsed by MassDOT or the MBTA.
- **Map, walking network, places and addresses:** © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). `public/data/walk.bin`
  and `public/data/places.bin` are derived databases, available under the
  [Open Database License](https://opendatacommons.org/licenses/odbl/). Map tiles come from OpenStreetMap's servers
  under their [tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
- **Place search for anything not in those files:** [Transitous](https://transitous.org) and its [data sources](https://transitous.org/sources/). Its
  [usage policy](https://transitous.org/api/) allows open-source, non-commercial use only.

If this ever becomes a paid service, place search and map tiles need to move to other providers first.

The code is under the [MIT License](LICENSE). The data above keeps its own licences.
