import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { routeColors } from './format';
import { REGION } from './region';
import type { Place, Trip } from './types';

interface Props {
  start: Place | null;
  stops: (Place | null)[];
  trip?: Trip;
  /** A pin was dragged; index -1 is the start. */
  onMove: (index: number, lat: number, lon: number) => void;
}

export default function TripMap({ start, stops, trip, onMove }: Props) {
  const moved = useRef(onMove);
  moved.current = onMove;
  const keepView = useRef(false);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    const m = L.map(el.current!, { zoomControl: false }).setView([REGION.center.lat, REGION.center.lon], REGION.zoom);
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Transit data: <a href="https://www.mbta.com/developers">MassDOT/MBTA</a>',
    }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(el.current!);
    return () => {
      resize.disconnect();
      m.remove();
    };
  }, []);

  useEffect(() => {
    const m = map.current!;
    const group = layer.current!;
    group.clearLayers();
    const bounds: [number, number][] = [];

    trip?.segments.forEach((s) =>
      s.itinerary.legs.forEach((leg) => {
        bounds.push(...leg.path);
        if (!leg.route) {
          L.polyline(leg.path, { color: '#142430', weight: 4, dashArray: '1 8', interactive: false }).addTo(group);
        } else {
          const label = document.createElement('span');
          label.textContent = `${leg.route.name} towards ${leg.headsign}`;
          L.polyline(leg.path, { color: '#fff', weight: 9, interactive: false }).addTo(group);
          L.polyline(leg.path, { color: routeColors(leg.route.color).bg, weight: 5 }).bindTooltip(label, { sticky: true }).addTo(group);
        }
      }),
    );

    const pin = (p: Place, text: string, index: number) => {
      bounds.push([p.lat, p.lon]);
      const marker = L.marker([p.lat, p.lon], {
        draggable: true,
        title: `${p.name} (drag to adjust)`,
        alt: p.name,
        icon: L.divIcon({ className: 'pin', html: text, iconSize: [28, 28] }),
      }).addTo(group);
      marker.on('dragend', () => {
        const at = marker.getLatLng().wrap();
        keepView.current = true;
        moved.current(index, at.lat, at.lng);
      });
    };
    const order = trip?.order ?? stops.map((_, i) => i);
    // Before planning, pins are unnumbered: there is no order yet.
    order.forEach((i, n) => stops[i] && pin(stops[i], trip ? String(n + 1) : '', i));
    if (start) pin(start, 'A', -1);

    if (bounds.length && !keepView.current) m.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    keepView.current = false;
  }, [start, stops, trip]);

  return <div ref={el} className="map" role="region" aria-label="Map of the trip" />;
}
