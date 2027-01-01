// The outlines the round map draws: what each layer adds, by the recipe it is drawn with.
import { expect, test } from "bun:test";
import type { ChunkFeature, ReleaseManifest } from "@opentown/contracts";
import { addShapes, emptyShapes, mergeShapes } from "../src/map-shapes";

type Layer = ReleaseManifest["layers"][number];
const layer = (render: Record<string, unknown> | undefined): Layer =>
  ({ key: "k", title: "K", entity_kind: "x", render }) as unknown as Layer;
const feature = (geometry: ChunkFeature["geometry"], props: Record<string, unknown> = {}): ChunkFeature => ({
  type: "Feature",
  geometry,
  properties: { _id: "a", _kind: "x", _p: {}, ...props },
});
// A degree is ten metres here: the test's own flat frame.
const flat = (lon: number, lat: number): [number, number] => [lon * 10, lat * 10];
const square: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

test("a street is a centre line with the width its data gives, else the layer's default, else 7 m", () => {
  const out = emptyShapes();
  const line: ChunkFeature["geometry"] = {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 0],
    ],
  };
  addShapes(
    out,
    layer({ recipe: "ribbon" }),
    [feature(line, { "road.surface_width_m": 9 }), feature(line)],
    flat,
  );
  addShapes(out, layer({ recipe: "ribbon", default_width_m: 5 }), [feature(line)], flat);
  expect(out.roads.map((r) => r.width)).toEqual([9, 7, 5]);
  expect(out.roads[0]?.line).toEqual([
    [0, 0],
    [10, 0],
  ]);
});

test("a building is its outline, and every part of a multi-part building counts", () => {
  const out = emptyShapes();
  addShapes(
    out,
    layer({ recipe: "building" }),
    [
      feature({ type: "Polygon", coordinates: [square] }),
      feature({ type: "MultiPolygon", coordinates: [[square], [square]] }),
    ],
    flat,
  );
  expect(out.buildings).toHaveLength(3);
  expect(out.buildings[0]?.[2]).toEqual([10, 10]);
});

test("only a surface that is water is water", () => {
  const out = emptyShapes();
  const poly = feature({ type: "Polygon", coordinates: [square] });
  addShapes(out, layer({ recipe: "surface", look: "water" }), [poly], flat);
  // A small paved outline is not water: it is under the size at which a surface is taken for a pond.
  addShapes(out, layer({ recipe: "surface" }), [poly], flat);
  expect(out.water).toHaveLength(1);
});

test("layers drawn any other way, or with no drawing, add nothing; a line in a building layer adds nothing", () => {
  const out = emptyShapes();
  const poly = feature({ type: "Polygon", coordinates: [square] });
  addShapes(out, layer({ recipe: "tree" }), [poly], flat);
  addShapes(out, layer(undefined), [poly], flat);
  addShapes(
    out,
    layer({ recipe: "building" }),
    [
      feature({
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      }),
    ],
    flat,
  );
  addShapes(out, layer({ recipe: "ribbon" }), [poly], flat);
  expect(out).toEqual(emptyShapes());
});

test("merging keeps every part, in order, and merging none is empty", () => {
  const a = {
    ...emptyShapes(),
    buildings: [
      [
        [0, 0],
        [1, 1],
        [0, 1],
      ] as [number, number][],
    ],
  };
  const b = {
    ...emptyShapes(),
    water: [
      [
        [5, 5],
        [6, 6],
        [5, 6],
      ] as [number, number][],
    ],
  };
  const m = mergeShapes([a, b]);
  expect(m.buildings).toHaveLength(1);
  expect(m.water).toHaveLength(1);
  expect(mergeShapes([])).toEqual(emptyShapes());
});
