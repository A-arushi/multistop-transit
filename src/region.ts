/** The area covered: everywhere the MBTA runs. */
export const REGION = {
  center: { lat: 42.3655, lon: -71.09 },
  zoom: 13,
  tz: 'America/New_York',
  bounds: { south: 41.5, north: 42.9, west: -72.0, east: -69.9 },
};

/** Where visitors can reach the maintainer. */
export const CONTACT_URL = 'https://github.com/A-arushi/multistop-transit/issues';

export const inRegion = ({ lat, lon }: { lat: number; lon: number }) => {
  const { south, north, west, east } = REGION.bounds;
  return lat > south && lat < north && lon > west && lon < east;
};
