// A shadow camera draws only the cells it can see: a building 500 m outside the 24 m near box has neither its
// walls nor its roof drawn into the box's map, on a phone or a desktop, and a building inside it has both.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import * as THREE from "three";
import { building } from "../src/recipes/building";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });

/** A flat-roofed building 8 m square with its middle at `e` metres east. */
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

/** Runs `fn` with the canvas the facade patterns draw on stubbed out, as there is none here. */
function headless<T>(fn: () => T): T {
  const canvas = globalThis.document;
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
    globalThis.document = canvas;
  }
}

for (const lowPower of [true, false]) {
  test(`${lowPower ? "phone" : "desktop"}: a building 500 m outside the near shadow box has no wall or roof drawn into its map`, () => {
    const ctx = {
      frame,
      settings: {},
      materials: {},
      hash: () => 0,
      lowPower,
      groundHeight: () => 0,
    };
    const built = headless(() =>
      building.build([house("a", 0), house("b", 500)], { recipe: "building" }, ctx),
    );
    // The far cells are built after the first frame: build them all here.
    const cells = [...built.pickables];
    while (built.deferred?.remaining()) cells.push(...built.deferred.step(Infinity, [0, 0]));
    // The 24 m near box looks straight down at the first building.
    const cam = new THREE.OrthographicCamera(-12, 12, 12, -12, 1, 200);
    cam.position.set(0, 100, 0);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
    );
    built.object.updateMatrixWorld(true);
    const total = [0, 0];
    const inBox = [0, 0];
    const names = new Set<string>();
    for (const q of cells) {
      const m = q.mesh;
      if (!m.castShadow || !/^building-(chunk|tiles)/.test(m.name)) continue;
      names.add(m.name.startsWith("building-chunk") ? "chunk" : "tiles");
      const seen = !m.frustumCulled || frustum.intersectsObject(m);
      const n = m.geometry.getAttribute("position").count / 3;
      for (let f = 0; f < n; f++) {
        const owner = q.owner(f);
        total[owner]!++;
        if (seen) inBox[owner]!++;
      }
    }
    // Both the walls (the chunk) and the roof (a tile mesh) are in the count.
    expect([...names].sort()).toEqual(["chunk", "tiles"]);
    expect(total[1]).toBeGreaterThan(0);
    expect(inBox[0]).toBe(total[0]);
    expect(inBox[1]).toBe(0);
  });
}
