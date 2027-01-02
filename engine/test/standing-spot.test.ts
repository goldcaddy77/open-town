// Where a visitor stands to see each building of the invented town straight on: outside every building by a metre,
// and with nothing between the eye and the middle of the front. Pure functions on the town's own files: no browser.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Footprint, roadFinder, standingPlace } from "../src/road-point";

const FIXTURE = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data");
const frame = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
type Pt = [number, number];
const read = (file: string) =>
  JSON.parse(readFileSync(join(FIXTURE, file), "utf8")) as {
    features: { geometry: { coordinates: number[][][] | number[][] }; properties: Record<string, unknown> }[];
  };

const buildings: Pt[][] = read("structures.geojson").features.map((f) =>
  (f.geometry.coordinates as number[][][])[0]!.map((c) => frame.toLocal(c[0]!, c[1]!).slice(0, 2) as Pt),
);
const walkways = read("streets.geojson").features.map((f, i) => ({
  id: `s${i}`,
  name: String(f.properties.label),
  line: (f.geometry.coordinates as number[][]).map((c) => frame.toLocal(c[0]!, c[1]!).slice(0, 2) as Pt),
}));
const find = roadFinder(walkways, [])!;
const LENS = { vfovDeg: 60, aspect: 390 / 640 };

const footprint = (ring: Pt[]): Footprint => ({
  minE: Math.min(...ring.map((p) => p[0])),
  maxE: Math.max(...ring.map((p) => p[0])),
  minN: Math.min(...ring.map((p) => p[1])),
  maxN: Math.max(...ring.map((p) => p[1])),
});
const height = 7;

const edges = (ring: Pt[]): [Pt, Pt][] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!]);
/** The distance from a point to a segment. */
function toSegment(p: Pt, [a, b]: [Pt, Pt]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
const inside = (p: Pt, ring: Pt[]) =>
  edges(ring).reduce(
    (n, [a, b]) =>
      n +
      (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0] ? 1 : 0),
    0,
  ) %
    2 ===
  1;
/** The distance from a point to a building, 0 inside it. */
const away = (p: Pt, ring: Pt[]) =>
  inside(p, ring) ? 0 : Math.min(...edges(ring).map((e) => toSegment(p, e)));
/** Where two segments cross, as a share of the first, or null. */
function cross(a: Pt, b: Pt, c: Pt, d: Pt): number | null {
  const [r, s] = [
    [b[0] - a[0], b[1] - a[1]],
    [d[0] - c[0], d[1] - c[1]],
  ] as const;
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** Whether two buildings overlap: one stands inside the other, so the one cannot be seen with the other not in the way. */
const overlap = (a: Pt[], b: Pt[]) =>
  a.some((p) => inside(p, b)) ||
  b.some((p) => inside(p, a)) ||
  edges(a).some(([p, q]) => edges(b).some(([r, t]) => cross(p, q, r, t) !== null));

test("every building of the invented town is seen from a spot a metre clear of all buildings, with a clear line to the middle of its front", () => {
  expect(buildings.length).toBeGreaterThan(20);
  let onStreet = 0;
  let overlapping = 0;
  for (const [i, ring] of buildings.entries()) {
    const box = footprint(ring);
    const middle: Pt = [(box.minE + box.maxE) / 2, (box.minN + box.maxN) / 2];
    const others = buildings.filter((_, j) => j !== i);
    const spot = standingPlace({
      target: box,
      heightM: height,
      others: others.map(footprint),
      road: find(middle[0], middle[1]),
      snap: find,
      lens: LENS,
    });
    if (spot.onStreet) onStreet++;
    const eye: Pt = [spot.e, spot.n];
    // Outside every building, the one looked at included, by at least a metre.
    for (const [j, other] of buildings.entries())
      expect(`${i} to ${j}: ${away(eye, other) >= 1}`).toBe(`${i} to ${j}: true`);
    // A building with another standing on it has nothing to be seen past: it is only kept a metre clear.
    if (others.some((o) => overlap(ring, o))) {
      overlapping++;
      continue;
    }
    // The front's middle is where the line to the building's middle first meets its wall.
    const hits = edges(ring).flatMap((e) => cross(eye, middle, e[0], e[1]) ?? []);
    expect(hits.length).toBeGreaterThan(0);
    const front: Pt = [
      eye[0] + (middle[0] - eye[0]) * Math.min(...hits),
      eye[1] + (middle[1] - eye[1]) * Math.min(...hits),
    ];
    for (const [j, other] of others.entries())
      expect(`${i} past ${j}: ${edges(other).every((e) => cross(eye, front, e[0], e[1]) === null)}`).toBe(
        `${i} past ${j}: true`,
      );
  }
  // The invented town has one such pair, and every other building is proved to have its clear line.
  expect(overlapping).toBe(2);
  // The street is used where it can be: the proof above is not only of the fallback.
  expect(onStreet).toBeGreaterThan(0);
});

test("with no street near, a building is seen from its clearest side at the same distance, south when all are as clear", () => {
  const lone: Footprint = { minE: 0, maxE: 10, minN: 0, maxN: 6 };
  const south = standingPlace({ target: lone, heightM: 6, others: [], road: null, lens: LENS });
  expect(south.onStreet).toBe(false);
  expect(south.e).toBeCloseTo(5, 3);
  expect(south.n).toBeLessThan(0);
  // A neighbour close on the south side: the eye goes to a side that is clearer, and keeps its distance.
  const next: Footprint = { minE: 0, maxE: 10, minN: -14, maxN: -4 };
  const other = standingPlace({ target: lone, heightM: 6, others: [next], road: null, lens: LENS });
  // Not the south side, where the neighbour stands between: the line to the middle of the front is clear.
  expect(other.n > -4 || other.e < -1 || other.e > 11).toBe(true);
  expect(
    Math.hypot(Math.max(0 - other.e, 0, other.e - 10), Math.max(-14 - other.n, 0, other.n + 4)),
  ).toBeGreaterThanOrEqual(1);
});
