// A driveway and a front walk from a house to a street with a sidewalk, in a square built as the page builds it (4 m
// lawn cells, and on sloping land the low-power 6 m): sampled every 10 cm from above, the highest surface inside the
// paving's outline is the paving, from the house to the sidewalk's back edge, on flat and on sloping land; and no
// paving lies over the sidewalk. Takes about 2 s: it builds the square three times (flat, sloping, sloping low power).
import { describe, expect, test } from "bun:test";
import {
  type ChunkFeature,
  type ChunkIndex,
  packNodes,
  projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { buildStreet, type StreetFiles, type StreetLook } from "../src/streaming/street";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

const manifest = {
  chunk_size_m: 200,
  frame: { origin: { lon: 12, lat: 48, h_m: 0 } },
  settings: {},
  layers: [
    {
      key: "roads",
      title: "R",
      entity_kind: "road",
      geometry: "line",
      render: { recipe: "ribbon", default_width_m: 7 },
      inspect: null,
    },
    {
      key: "drives",
      title: "D",
      entity_kind: "driveway",
      geometry: "polygon",
      render: { recipe: "surface", color: "#999999" },
      inspect: null,
    },
    {
      key: "walks",
      title: "W",
      entity_kind: "walk",
      geometry: "polygon",
      render: { recipe: "surface", color: "#aaaaaa" },
      inspect: null,
    },
  ],
} as unknown as ReleaseManifest;

const feature = (id: string, geometry: ChunkFeature["geometry"], props: Record<string, unknown>) =>
  ({ type: "Feature", geometry, properties: { _id: id, _p: {}, ...props } }) as unknown as ChunkFeature;
const rect = (e0: number, n0: number, w: number, h: number): ChunkFeature["geometry"] => ({
  type: "Polygon",
  coordinates: [[at(e0, n0), at(e0 + w, n0), at(e0 + w, n0 + h), at(e0, n0 + h), at(e0, n0)]],
});

/** The street runs east at n = 100, 7 m of road and a 2 m sidewalk on its north side: curb and walk reach n 105.65. */
const ROAD_N = 100;
const BACK_EDGE_N = ROAD_N + 3.5 + 0.15 + 2;
const HOUSE_N = 120;
/** A driveway and a front walk that start in the sidewalk (as a plan that reaches the curb does) and end at the house. */
const DRIVE = { e0: 60, e1: 63, n0: ROAD_N + 3, n1: HOUSE_N };
const WALK = { e0: 70, e1: 71.2, n0: ROAD_N + 3, n1: HOUSE_N };
const roads = [
  feature(
    "street",
    { type: "LineString", coordinates: [at(10, ROAD_N), at(190, ROAD_N)] },
    { "road.surface_width_m": 7, "road.sidewalk_left_m": 2 },
  ),
];
const box = (b: typeof DRIVE) => rect(b.e0, b.n0, b.e1 - b.e0, b.n1 - b.n0);

function world(land: (e: number, n: number) => number, extraDrives: ChunkFeature[] = []) {
  const url = (name: string) => `blobs/${name}.json`;
  const ref = (name: string) => ({ url: url(name), sha256: "0".repeat(64), bytes: 1, count: 1 });
  const groundFile = (i: number, j: number) => {
    const cols = 21;
    const v = new Int16Array(cols * cols);
    for (let b = 0; b < cols; b++)
      for (let a = 0; a < cols; a++)
        v[b * cols + a] = Math.round(land(i * 200 + a * 10, j * 200 + b * 10) / 0.01);
    return {
      v: 1,
      id: `${i}_${j}`,
      e0: i * 200,
      n0: j * 200,
      cell_m: 10,
      cols,
      rows: cols,
      unit_m: 0.01,
      data: packNodes(v, cols, cols),
    };
  };
  const index = new Map<string, ChunkIndex[]>();
  const body = new Map<string, unknown>();
  for (let i = -1; i <= 2; i++)
    for (let j = -1; j <= 1; j++) {
      const own = i === 0 && j === 0;
      index.set(`${i}_${j}`, [
        {
          id: `${i}_${j}`,
          bounds: [0, 0, 0, 0],
          layers: own ? { roads: ref("r"), drives: ref("d"), walks: ref("w") } : {},
          ground: ref(`g${i}_${j}`),
        } as ChunkIndex,
      ]);
      body.set(`https://t.test/d/${url(`g${i}_${j}`)}`, groundFile(i, j));
    }
  body.set(`https://t.test/d/${url("r")}`, { features: roads });
  body.set(`https://t.test/d/${url("d")}`, { features: [feature("drive", box(DRIVE), {}), ...extraDrives] });
  body.set(`https://t.test/d/${url("w")}`, { features: [feature("walk", box(WALK), {})] });
  const files: StreetFiles = {
    manifest,
    frame,
    base: "https://t.test/d/",
    index,
    json: async (u) => {
      if (!body.has(u)) throw new Error(`missing ${u}`);
      return structuredClone(body.get(u));
    },
  };
  return files;
}

const grass = new THREE.MeshBasicMaterial();
const look = (lowPower = false): StreetLook => ({
  materials: {},
  grass,
  concrete: new THREE.MeshBasicMaterial(),
  lowPower,
  dark: false,
  yieldTurn: async () => {},
});

type Kind = "grass" | "paving" | "other";
interface Tri {
  kind: Kind;
  p: [number, number, number, number, number, number, number, number, number];
}

/** Every triangle the square draws, with what it is: the lawn, a paving layer's, or anything else (road, curb, sidewalk). */
async function drawn(land: (e: number, n: number) => number, lowPower = false): Promise<Tri[]> {
  const street = await buildStreet(world(land), look(lowPower), [0, 0]);
  const paving = new Set(street.pickables.filter((p) => p.layer.entity_kind !== "road").map((p) => p.mesh));
  const out: Tri[] = [];
  street.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const kind: Kind = paving.has(m) ? "paving" : m.material === grass ? "grass" : "other";
    const a = m.geometry.getAttribute("position");
    const index = m.geometry.index;
    const n = index ? index.count : a.count;
    for (let k = 0; k + 2 < n; k += 3) {
      const v = [0, 1, 2].map((d) => (index ? index.getX(k + d) : k + d));
      out.push({ kind, p: v.flatMap((i) => [a.getX(i), a.getY(i), a.getZ(i)]) as Tri["p"] });
    }
  });
  return out;
}

/** The highest triangle over a point (east, north) and what it is. */
function topOver(tris: readonly Tri[], e: number, n: number): { y: number; kind: Kind } | null {
  let top: { y: number; kind: Kind } | null = null;
  for (const { kind, p } of tris) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = p;
    if (Math.max(ax, bx, cx) < e || Math.min(ax, bx, cx) > e) continue;
    const [an, bn, cn] = [-az, -bz, -cz];
    const den = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
    if (Math.abs(den) < 1e-12) continue;
    const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / den;
    const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / den;
    const w = 1 - u - v;
    if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
    const y = u * ay + v * by + w * cy;
    if (!top || y > top.y + 1e-9) top = { y, kind };
  }
  return top;
}

const lands = {
  flat: (_e: number, _n: number) => 2,
  sloping: (e: number, n: number) => 2 + 0.04 * (e - 60) + 0.07 * (n - ROAD_N) + 0.4 * Math.sin(e / 7),
};

// The squares have two lawn steps, 4 m and the low-power 6 m: paving is cut from whichever cells are drawn.
const built: Record<string, Promise<Tri[]>> = {
  ...Object.fromEntries(Object.entries(lands).map(([name, land]) => [name, drawn(land)])),
  "sloping (6 m lawn)": drawn(lands.sloping, true),
};

describe("a driveway and a walk from a house to a street with a sidewalk", () => {
  for (const name of Object.keys(built)) {
    test(`on ${name} land the paving is the top surface from the house to the sidewalk's back edge`, async () => {
      const tris = await built[name]!;
      expect(tris.some((t) => t.kind === "paving")).toBe(true);
      let sampled = 0;
      const buried: string[] = [];
      for (const b of [DRIVE, WALK])
        for (let e = b.e0 + 0.05; e < b.e1; e += 0.1)
          for (let n = BACK_EDGE_N + 0.05; n < b.n1 - 0.02; n += 0.1) {
            sampled++;
            const top = topOver(tris, e, n);
            if (top?.kind !== "paving") buried.push(`${e.toFixed(2)},${n.toFixed(2)} ${top?.kind}`);
          }
      expect(sampled).toBeGreaterThan(2000);
      expect(buried).toEqual([]);
    });

    test(`on ${name} land no paving lies over the sidewalk, and the sidewalk is the top surface across it`, async () => {
      const tris = await built[name]!;
      const over: string[] = [];
      let sampled = 0;
      for (const b of [DRIVE, WALK])
        for (let e = b.e0 + 0.05; e < b.e1; e += 0.1)
          for (let n = ROAD_N + 3.7; n < BACK_EDGE_N - 0.05; n += 0.1) {
            sampled++;
            const top = topOver(tris, e, n);
            if (top?.kind !== "other") over.push(`${e.toFixed(2)},${n.toFixed(2)} ${top?.kind}`);
          }
      expect(sampled).toBeGreaterThan(100);
      expect(over).toEqual([]);
      // No triangle of paving reaches into the sidewalk's span at all.
      const reaching = tris.filter(
        (t) => t.kind === "paving" && [t.p[2], t.p[5], t.p[8]].some((z) => -z < BACK_EDGE_N - 0.02),
      );
      expect(reaching.length).toBe(0);
    });
  }
});

// What the square drew before its paving was part of the ground (the lawn's cells and the paving's sheets): the
// ground's and the paving's triangles may rise by 3% and no more.
const BEFORE_TRIANGLES: Record<string, number> = { flat: 5026, sloping: 5168 };
for (const name of Object.keys(lands))
  test(`on ${name} land the lawn and paving together have at most 3% more triangles than before paving joined the ground`, async () => {
    const tris = (await built[name]!).filter((t) => t.kind !== "other").length;
    expect(tris).toBeLessThanOrEqual(BEFORE_TRIANGLES[name]! * 1.03);
  });

// A drive is filed under the square of its middle and reaches past the edge: the square beside it paves its own side.
const CROSSING = { e0: 197.5, e1: 201, n0: ROAD_N + 6, n1: HOUSE_N };
describe("a driveway across the edge of two squares", () => {
  test("is paving from end to end in both squares, and a tap in the far one names it", async () => {
    const files = world(lands.flat, [feature("across", box(CROSSING), {})]);
    const squares = await Promise.all(
      (
        [
          [0, 0],
          [1, 0],
        ] as const
      ).map(async (c) => {
        const street = await buildStreet(files, look(), c);
        const paving = new Set(
          street.pickables.filter((p) => p.layer.entity_kind !== "road").map((p) => p.mesh),
        );
        const tris: Tri[] = [];
        street.group.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const a = m.geometry.getAttribute("position");
          for (let k = 0; k + 2 < a.count; k += 3)
            tris.push({
              kind: paving.has(m) ? "paving" : m.material === grass ? "grass" : "other",
              p: [0, 1, 2].flatMap((d) => [a.getX(k + d), a.getY(k + d), a.getZ(k + d)]) as Tri["p"],
            });
        });
        return { street, tris };
      }),
    );
    const buried: string[] = [];
    let sampled = 0;
    for (let e = CROSSING.e0 + 0.05; e < CROSSING.e1; e += 0.1)
      for (let n = CROSSING.n0 + 0.05; n < CROSSING.n1 - 0.02; n += 0.1) {
        sampled++;
        const [own, far] = [squares[0]!, squares[1]!];
        const top = topOver(e < 200 ? own.tris : far.tris, e, n);
        if (top?.kind !== "paving") buried.push(`${e.toFixed(2)},${n.toFixed(2)} ${top?.kind}`);
      }
    expect(sampled).toBeGreaterThan(400);
    expect(buried).toEqual([]);
    // The far square's paving is the drive: its byId is the drive, not a neighbour's copy drawn twice.
    const far = squares[1]!.street;
    expect(far.pickables.filter((p) => p.layer.key === "drives").length).toBeGreaterThan(0);
    expect(far.byId.has("across")).toBe(false);
    expect(squares[0]!.street.byId.has("across")).toBe(true);
  });
});
