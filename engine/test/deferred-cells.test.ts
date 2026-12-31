// A building layer builds its 50 m cell meshes after the first frame, nearest the walker first, and the cells
// it ends with are the ones it would have built all at once.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { building } from "../src/recipes/building";
import { headless } from "./headless";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const house = (id: string, e: number) =>
  ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [e - 4, -4],
          [e + 4, -4],
          [e + 4, 4],
          [e - 4, 4],
          [e - 4, -4],
        ].map(([x, n]) => frame.toLonLat(x!, n!).slice(0, 2)),
      ],
    },
    properties: {
      _id: id,
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.top_elevation_m": 6,
      "roof.form": "flat",
    },
  }) as unknown as ChunkFeature;

const ctx = { frame, settings: {}, materials: {}, hash: () => 0, lowPower: false, groundHeight: () => 0 };
const build = () =>
  headless(() => building.build([house("a", 0), house("b", 500)], { recipe: "building" }, ctx));
const chunkMeshes = (b: ReturnType<typeof build>) => b.object.getObjectByName("building");

test("no cell mesh exists when the layer is built, and the far cell waits while the near one is built first", () => {
  const b = build();
  expect(b.pickables.some((p) => p.mesh.name === "building-chunk")).toBe(false);
  expect(chunkMeshes(b)!.children.length).toBe(0);
  // Two cell meshes and two foundation jobs (one per 50 m cell, no triangles on flat ground) wait.
  expect(b.deferred!.remaining()).toBe(4);
  // The walker stands at the second building (500 m east, three.js x): its cell comes first.
  const cells: ReturnType<NonNullable<typeof b.deferred>["step"]> = [];
  while (b.deferred!.remaining())
    cells.push(...b.deferred!.step(0, [500, 0]).filter((p) => p.mesh.name === "building-chunk"));
  expect(cells.map((p) => p.owner(0))).toEqual([1, 0]);
  expect(chunkMeshes(b)!.children.length).toBe(2);
});

test("a slice builds nothing when nothing is left, and the cells end the same whatever the order", () => {
  const a = build();
  const z = build();
  const all = (b: ReturnType<typeof build>, at: [number, number]) => {
    const out = [];
    while (b.deferred!.remaining()) out.push(...b.deferred!.step(0, at));
    expect(b.deferred!.step(8, at)).toEqual([]);
    return out;
  };
  const tri = (ps: ReturnType<typeof all>) =>
    ps.map((p) => [p.owner(0), p.mesh.geometry.getAttribute("position").count]).sort((x, y) => x[0]! - y[0]!);
  expect(tri(all(a, [0, 0]))).toEqual(tri(all(z, [500, 0])));
});
