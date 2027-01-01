// One badly drawn outline must not take the land from a release (invented town Testville).
import { expect, test } from "bun:test";
import { projector } from "@opentown/contracts";
import { assertGroundCut, centroidOf, chunkOf } from "../src/publish";

const collection = {
  type: "GeometryCollection",
  geometries: [
    {
      type: "Polygon",
      coordinates: [
        [
          [174.778, -41.29],
          [174.779, -41.29],
          [174.779, -41.289],
          [174.778, -41.29],
        ],
      ],
    },
    {
      type: "LineString",
      coordinates: [
        [174.78, -41.29],
        [174.781, -41.291],
      ],
    },
  ],
};

test("a collection has a place: the mean of all its corners, lines included", () => {
  const [lon, lat] = centroidOf(collection);
  expect(lon).toBeCloseTo((174.778 * 2 + 174.779 * 2 + 174.78 + 174.781) / 6, 9);
  expect(lat).toBeCloseTo((-41.29 * 3 - 41.289 - 41.29 - 41.291) / 6, 9);
});

test("a shape with no corners stops the publish with its type and first corners, never a cell called NaN", () => {
  const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
  expect(() => chunkOf({ type: "GeometryCollection", geometries: [] }, P, 100)).toThrow(
    /a GeometryCollection has no place on the map: \{"type":"GeometryCollection"/,
  );
  expect(chunkOf(collection, P, 100)).toMatch(/^-?\d+_-?\d+$/);
});

test("packs with ground heights and a release with no ground stop with a clear error", () => {
  expect(() => assertGroundCut(1, null)).toThrow(
    "the packs hold ground heights, but this release got no ground",
  );
  expect(() => assertGroundCut(0, null)).not.toThrow();
});
