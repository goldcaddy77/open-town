// A town's local frame: east, north, up in metres around an origin on the WGS84 ellipsoid.
// Exact (geodetic to ECEF to ENU), so it holds for any town anywhere, not only near one latitude.

const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const RAD = Math.PI / 180;

export interface Origin {
  lon: number;
  lat: number;
  h_m: number;
}

function ecef(lon: number, lat: number, h: number): [number, number, number] {
  const sl = Math.sin(lat * RAD);
  const cl = Math.cos(lat * RAD);
  const n = A / Math.sqrt(1 - E2 * sl * sl);
  return [(n + h) * cl * Math.cos(lon * RAD), (n + h) * cl * Math.sin(lon * RAD), (n * (1 - E2) + h) * sl];
}

export interface Projector {
  /** WGS84 degrees (and metres above the origin's height datum) to local metres. */
  toLocal(lon: number, lat: number, h?: number): [number, number, number];
  /** Local metres back to WGS84 degrees. */
  toLonLat(e: number, n: number, u?: number): [number, number, number];
}

export function projector(origin: Origin): Projector {
  const [x0, y0, z0] = ecef(origin.lon, origin.lat, origin.h_m);
  const sl = Math.sin(origin.lat * RAD);
  const cl = Math.cos(origin.lat * RAD);
  const so = Math.sin(origin.lon * RAD);
  const co = Math.cos(origin.lon * RAD);
  return {
    toLocal(lon, lat, h = origin.h_m) {
      const [x, y, z] = ecef(lon, lat, h);
      const dx = x - x0;
      const dy = y - y0;
      const dz = z - z0;
      return [
        -so * dx + co * dy,
        -sl * co * dx - sl * so * dy + cl * dz,
        cl * co * dx + cl * so * dy + sl * dz,
      ];
    },
    toLonLat(e, n, u = 0) {
      // ENU to ECEF, then Bowring's iteration back to geodetic. Converges in a few steps at town scale.
      const x = x0 - so * e - sl * co * n + cl * co * u;
      const y = y0 + co * e - sl * so * n + cl * so * u;
      const z = z0 + cl * n + sl * u;
      const lon = Math.atan2(y, x);
      const p = Math.hypot(x, y);
      let lat = Math.atan2(z, p * (1 - E2));
      let h = 0;
      for (let i = 0; i < 6; i++) {
        const s = Math.sin(lat);
        const nn = A / Math.sqrt(1 - E2 * s * s);
        h = p / Math.cos(lat) - nn;
        lat = Math.atan2(z, p * (1 - (E2 * nn) / (nn + h)));
      }
      return [lon / RAD, lat / RAD, h];
    },
  };
}
