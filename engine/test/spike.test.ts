// The extraction spike: the four riskiest carried modules (building geometry, navigation,
// collision, facades) driven with an invented town's data through the metres adapter only.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { buildShells } from "../oc/building-geometry.mjs";
import { FACADE_KINDS, facadeCanvas, setCanvasFactory } from "../oc/facades.js";
import { createNavigator } from "../oc/navigation.mjs";
import { createWalls } from "../oc/roam.mjs";
import { ringToTenths, toEngine } from "../src/adapters/frame";
import { buildingSolid } from "../src/recipes/building-form";

const dir = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data");
const read = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
const local = (c: number[]) => P.toLocal(c[0]!, c[1]!).slice(0, 2) as [number, number];

const structures = read("structures.geojson").features as {
  properties: Record<string, number | string>;
  geometry: { coordinates: number[][][] };
}[];

test("building-geometry builds walls and roofs with per-entity triangle ranges", () => {
  const input = structures.map((f, row) => {
    const ring = f.geometry.coordinates[0]!.map(local);
    const g = +f.properties.ground_m!;
    const model = buildingSolid({
      ring,
      eave_m: +f.properties.eaves_m! - g,
      top_m: +f.properties.peak_m! - g,
      roof: +f.properties.peak_m! - +f.properties.eaves_m! > 1 ? "gable" : "flat",
      ridge_bearing_deg: null,
    });
    return { row, model, building: true, stories: 2 };
  });
  const out = buildShells(input);
  expect(out.rows.size).toBe(structures.length);
  let prev = 0;
  for (const [, r] of out.rows) {
    expect(r.start).toBe(prev);
    expect(r.end).toBeGreaterThan(r.start);
    prev = r.end;
  }
  expect(out.vertices.length).toBe(out.surfaces.length * 18);
  // A gabled house reaches its measured top; heights survive the adapter within a centimetre.
  const first = structures[0]!.properties;
  const h = +first.peak_m! - +first.ground_m!;
  expect(Math.abs(out.rows.get(0).h - toEngine(h))).toBeLessThan(toEngine(0.01));
});

test("navigation follows the invented streets and turns at the crossing", () => {
  const streets = read("streets.geojson").features as {
    properties: Record<string, string | number>;
    geometry: { coordinates: number[][] };
  }[];
  // Node ids from snapped endpoints, the same way publish derives them.
  const nodes = new Map<string, number>();
  const node = (c: [number, number]) => {
    const k = `${Math.round(c[0] * 2)},${Math.round(c[1] * 2)}`;
    if (!nodes.has(k)) nodes.set(k, nodes.size);
    return nodes.get(k)!;
  };
  const paths = streets.map((s) => {
    const pts = s.geometry.coordinates.map(local);
    return [s.properties.label, ringToTenths(pts), 0, node(pts[0]!), node(pts.at(-1)!)];
  });
  const nav = createNavigator(paths);
  const at = nav.nearest(toEngine(-100), toEngine(1))!;
  expect(at.dist).toBeLessThan(toEngine(2));
  const pos = { i: at.i, d: at.d, dir: 1 };
  const ahead = nav.advance(pos, toEngine(150));
  const s = nav.sample(ahead);
  expect(s.name).toBe("ORCHARD WAY");
  expect(nav.turns(nav.advance(pos, toEngine(80))).length).toBeGreaterThan(0);
});

test("roam walls stop a walker at a house and let them pass along the street", () => {
  const footprints = structures.map((f) => {
    const ring = ringToTenths(f.geometry.coordinates[0]!.map(local));
    const xs = ring.filter((_, i) => i % 2 === 0).map((v) => v / 10);
    const ys = ring.filter((_, i) => i % 2 === 1).map((v) => v / 10);
    const rec: unknown[] & { box?: number[] } = [f.properties.ref, 0, "BLDG", [[ring]]];
    rec.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    return rec;
  });
  const walls = createWalls(footprints);
  // Walk north from the street centre into house 1 on the north side.
  const ring = structures[0]!.geometry.coordinates[0]!.map(local);
  const cx = (ring[0]![0] + ring[1]![0]) / 2;
  const [x, y] = walls.move(toEngine(cx), toEngine(0), 0, toEngine(40));
  expect(walls.inside(x, y)).toBe(false);
  expect(y).toBeLessThan(toEngine(ring[0]![1]));
  // Along the street nothing blocks.
  const [x2] = walls.move(toEngine(-150), toEngine(0), toEngine(100), 0);
  expect(x2).toBeCloseTo(toEngine(-50), 3);
});

test("facades draw for every material through an injected canvas", () => {
  const calls: string[] = [];
  const ctx = new Proxy(
    {},
    {
      get(_t, k) {
        if (k === "getImageData" || k === "createImageData")
          return (...a: number[]) => {
            const [w, h] = k === "createImageData" ? [a[0]!, a[1]!] : [a[2]!, a[3]!];
            return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
          };
        if (k === "createLinearGradient" || k === "createRadialGradient" || k === "createPattern")
          return () => ({ addColorStop() {} });
        return (..._a: unknown[]) => {
          calls.push(String(k));
        };
      },
      set() {
        return true;
      },
    },
  );
  setCanvasFactory((w: number, h: number) => ({ width: w, height: h, getContext: () => ctx }));
  for (const k of FACADE_KINDS) for (const v of [0, 1, 2, 3]) expect(facadeCanvas(k, v, false)).toBeTruthy();
  expect(calls.length).toBeGreaterThan(100);
});
