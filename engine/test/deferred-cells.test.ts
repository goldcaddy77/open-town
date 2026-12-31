// A building layer builds its 50 m cell meshes after the first frame, nearest the walker first, and the cells
// it ends with are the ones it would have built all at once.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { building } from "../src/recipes/building";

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

function headless<T>(fn: () => T): T {
  const saved = globalThis.document;
  const blank = new Proxy(
    {},
    {
      get: (_t, k) =>
        typeof k === "string" && k.endsWith("Gradient")
          ? () => ({ addColorStop() {} })
          : k === "createImageData" || k === "getImageData"
            ? (...a: number[]) => ({
                data: new Uint8ClampedArray((a.length > 2 ? a[2]! * a[3]! : a[0]! * a[1]!) * 4),
              })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = { createElement: () => ({ getContext: () => blank }) } as unknown as Document;
  try {
    return fn();
  } finally {
    globalThis.document = saved;
  }
}

const ctx = { frame, settings: {}, materials: {}, hash: () => 0, lowPower: false, groundHeight: () => 0 };
const build = () =>
  headless(() => building.build([house("a", 0), house("b", 500)], { recipe: "building" }, ctx));
const chunkMeshes = (b: ReturnType<typeof build>) => b.object.getObjectByName("building");

test("no cell mesh exists when the layer is built, and the far cell waits while the near one is built first", () => {
  const b = build();
  expect(b.pickables.some((p) => p.mesh.name === "building-chunk")).toBe(false);
  expect(chunkMeshes(b)!.children.length).toBe(0);
  expect(b.deferred!.remaining()).toBe(2);
  // The walker stands at the second building (500 m east, three.js x): its cell comes first.
  const first = b.deferred!.step(0, [500, 0]);
  expect(first.length).toBe(1);
  expect(b.deferred!.remaining()).toBe(1);
  expect(first[0]!.owner(0)).toBe(1);
  const rest = b.deferred!.step(0, [500, 0]);
  expect(rest[0]!.owner(0)).toBe(0);
  expect(b.deferred!.remaining()).toBe(0);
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
