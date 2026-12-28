// Writes the Testville fixture: an invented town on the other side of the world from any real
// pack, with a different projected frame, metric source units and its own field names. If anything
// shaped like a real town sneaks into code, Testville stops working. Deterministic: run it again and
// the files are byte-identical.  bun tests/fixtures/make-testville.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projector } from "../../contracts/src/frame";

const ORIGIN = { lon: 174.7805, lat: -41.2905, h_m: 0 };
const P = projector(ORIGIN);
const root = join(import.meta.dir, "packs");
const ll = (e: number, n: number): [number, number] => {
  const [lon, lat] = P.toLonLat(e, n, 0);
  return [Math.round(lon * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7];
};
let seed = 20261227;
const rand = () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const fc = (features: unknown[]) => `${JSON.stringify({ type: "FeatureCollection", features }, null, 1)}\n`;
const ring = (pts: [number, number][]) => {
  const r = pts.map(([e, n]) => ll(e, n));
  r.push(r[0]!);
  return r;
};

// Streets: Orchard Way runs east to west, Kiln Road crosses it at e = 0.
const streets = [
  {
    id: "S1",
    name: "ORCHARD WAY",
    line: [
      [-160, 0],
      [0, 0],
    ],
    width: 7.5,
    row: 14,
  },
  {
    id: "S2",
    name: "ORCHARD WAY",
    line: [
      [0, 0],
      [170, 4],
    ],
    width: 7.5,
    row: 14,
  },
  {
    id: "S3",
    name: "KILN ROAD",
    line: [
      [0, -120],
      [0, 0],
    ],
    width: 9,
    row: 16,
  },
  {
    id: "S4",
    name: "KILN ROAD",
    line: [
      [0, 0],
      [0, 110],
    ],
    width: 9,
    row: 16,
  },
];
const streetFeatures = streets.map((s) => ({
  type: "Feature",
  properties: {
    seg: s.id,
    label: s.name,
    carriage_m: s.width,
    reserve_m: s.row,
    footpath_l: 1.8,
    footpath_r: 1.8,
  },
  geometry: { type: "LineString", coordinates: s.line.map(([e, n]) => ll(e!, n!)) },
}));

// Houses on both sides of Orchard Way, numbered odd north, even south.
const houses: unknown[] = [];
const addresses: unknown[] = [];
// Per-home rows from the council's rating roll, joined to a house by its lot. Three shapes:
// a single house, a side-by-side pair with one number each (the buildings layer gives only the
// first), and two flats one above the other under one number. Their address points sit inside the
// house, as a town's address points do.
const roll: unknown[] = [];
// Accounts for the property-card connector: a point inside three houses (the cards pack is separate).
const cardPoints: unknown[] = [];
// Each house's lot: from the edge of the right of way (7 m off the street's line) to well behind the
// house, a little wider than the house, with a gap to the next lot. The sidewalk lies in the strip
// between the lot and the street.
const lots: unknown[] = [];
const homesOf: Record<number, { acct: string; hno: string; flat: string; levels: string; use: string }[]> = {
  9: [{ acct: "R-9", hno: "9", flat: "", levels: "2", use: "Detached" }],
  11: [
    { acct: "R-11", hno: "11", flat: "", levels: "2", use: "Semi" },
    { acct: "R-13", hno: "13", flat: "", levels: "2", use: "Semi" },
  ],
  8: [
    { acct: "R-8-1", hno: "8", flat: "1", levels: "1", use: "Flat" },
    { acct: "R-8-2", hno: "8", flat: "2", levels: "1", use: "Flat" },
  ],
};
const numberOf: Record<number, string> = { 11: "11-13" };
let n = 0;
for (const side of [1, -1]) {
  for (let i = 0; i < 13; i++) {
    const along = -140 + i * 22;
    if (Math.abs(along) < 12) continue;
    const num = side > 0 ? 1 + 2 * i : 2 + 2 * i;
    const w = 8 + rand() * 3;
    const d = 10 + rand() * 4;
    const set = 8 + rand() * 3;
    const tilt = along > 0 ? (4 / 170) * along : 0;
    const n0 = side * (7 + set) + tilt;
    const n1 = n0 + side * d;
    const pts: [number, number][] = [
      [along - w / 2, n0],
      [along + w / 2, n0],
      [along + w / 2, n1],
      [along - w / 2, n1],
    ];
    const ground = 20 + along * 0.01;
    const flat = i % 4 === 3;
    const eaves = ground + (flat ? 7.5 : 5.6 + rand() * 1.2);
    const peak = flat ? eaves + 0.2 : eaves + 2.6 + rand() * 1.4;
    houses.push({
      type: "Feature",
      properties: {
        ref: `TV-${100 + n}`,
        kind: "house",
        ground_m: Math.round(ground * 100) / 100,
        eaves_m: Math.round(eaves * 100) / 100,
        peak_m: Math.round(peak * 100) / 100,
        addr: `${num} ORCHARD WAY`,
        built: 1950 + Math.floor(rand() * 60),
        lot: `L-${num}`,
      },
      geometry: { type: "Polygon", coordinates: [ring(pts)] },
    });
    lots.push({
      type: "Feature",
      properties: { lot: `L-${num}` },
      geometry: {
        type: "Polygon",
        coordinates: [
          ring([
            [along - w / 2 - 1.5, side * 7 + tilt],
            [along + w / 2 + 1.5, side * 7 + tilt],
            [along + w / 2 + 1.5, n1 + side * 8],
            [along - w / 2 - 1.5, n1 + side * 8],
          ]),
        ],
      },
    });
    const rows = homesOf[num];
    const no = numberOf[num] ?? String(num);
    addresses.push({
      type: "Feature",
      properties: {
        pid: `A-${num}`,
        no,
        full: `${no} ORCHARD WAY`,
        road: "ORCHARD WAY",
        ref: `TV-${100 + n}`,
      },
      geometry: {
        type: "Point",
        coordinates: rows ? ll(along, (n0 + n1) / 2) : ll(along, side * 7.5 + tilt),
      },
    });
    if (side > 0 && i >= 1 && i <= 3)
      cardPoints.push({
        type: "Feature",
        properties: { account: String(7000 + num) },
        geometry: { type: "Point", coordinates: ll(along, (n0 + n1) / 2) },
      });
    for (const r of rows ?? [])
      roll.push({
        type: "Feature",
        properties: { ...r, lot: `L-${num}` },
        geometry: { type: "Polygon", coordinates: [ring(pts)] },
      });
    if (i === 2) {
      // A shed behind one house, for the outbuilding path.
      const s0 = n1 + side * 3;
      houses.push({
        type: "Feature",
        properties: {
          ref: `TV-${100 + n}-S`,
          kind: "shed",
          ground_m: Math.round(ground * 100) / 100,
          eaves_m: Math.round((ground + 2.3) * 100) / 100,
          peak_m: Math.round((ground + 3.1) * 100) / 100,
          addr: `${num} ORCHARD WAY`,
          built: null,
        },
        geometry: {
          type: "Polygon",
          coordinates: [
            ring([
              [along - 2, s0],
              [along + 2, s0],
              [along + 2, s0 + side * 3],
              [along - 2, s0 + side * 3],
            ]),
          ],
        },
      });
    }
    n++;
  }
}
// A corner shop on Kiln Road, outside the area's selection but inside its buffer.
houses.push({
  type: "Feature",
  properties: {
    ref: "TV-900",
    kind: "house",
    ground_m: 20,
    eaves_m: 27,
    peak_m: 27.3,
    addr: "4 KILN ROAD",
    built: 1931,
  },
  geometry: {
    type: "Polygon",
    coordinates: [
      ring([
        [9, 14],
        [24, 14],
        [24, 32],
        [9, 32],
      ]),
    ],
  },
});
addresses.push({
  type: "Feature",
  properties: { pid: "A-K4", no: "4", road: "KILN ROAD", ref: "TV-900" },
  geometry: { type: "Point", coordinates: ll(5, 22) },
});
// A house far outside the area, which must never be published with it.
houses.push({
  type: "Feature",
  properties: {
    ref: "TV-999",
    kind: "house",
    ground_m: 20,
    eaves_m: 26,
    peak_m: 29,
    addr: "90 KILN ROAD",
    built: 1990,
  },
  geometry: {
    type: "Polygon",
    coordinates: [
      ring([
        [10, 96],
        [20, 96],
        [20, 106],
        [10, 106],
      ]),
    ],
  },
});

const boundary = {
  type: "Feature",
  properties: { nm: "Testville" },
  geometry: {
    type: "Polygon",
    coordinates: [
      ring([
        [-400, -300],
        [400, -300],
        [400, 300],
        [-400, 300],
      ]),
    ],
  },
};
// Something outside the boundary that a clip must drop.
houses.push({
  type: "Feature",
  properties: {
    ref: "TV-OUT",
    kind: "house",
    ground_m: 20,
    eaves_m: 26,
    peak_m: 29,
    addr: "1 FAR LANE",
    built: 1990,
  },
  geometry: {
    type: "Polygon",
    coordinates: [
      ring([
        [600, 0],
        [610, 0],
        [610, 10],
        [600, 10],
      ]),
    ],
  },
});

const benches = [
  [-60, 7.8],
  [30, -7.9],
  [90, 9.6],
  [-120, -7.8],
].map(([e, nn], i) => ({
  type: "Feature",
  properties: { bench_no: `B${i + 1}`, seats: 2 + (i % 2), material: i % 2 ? "timber" : "steel" },
  geometry: { type: "Point", coordinates: ll(e!, nn!) },
}));

const tv = join(root, "zz-testville", "data");
mkdirSync(tv, { recursive: true });
writeFileSync(join(tv, "boundary.geojson"), fc([boundary]));
writeFileSync(join(tv, "streets.geojson"), fc(streetFeatures));
writeFileSync(join(tv, "structures.geojson"), fc(houses));
writeFileSync(join(tv, "addresses.geojson"), fc(addresses));
writeFileSync(join(tv, "roll.geojson"), fc(roll));
writeFileSync(join(tv, "lots.geojson"), fc(lots));
const cz = join(root, "..", "card-packs", "zz-cards", "data");
mkdirSync(cz, { recursive: true });
writeFileSync(join(cz, "accounts.geojson"), fc(cardPoints));
const bz = join(root, "..", "extra-packs", "zz-benches", "data");
mkdirSync(bz, { recursive: true });
writeFileSync(join(bz, "benches.geojson"), fc(benches));
console.log(
  `testville: ${houses.length} structures, ${addresses.length} addresses, ${benches.length} benches`,
);
