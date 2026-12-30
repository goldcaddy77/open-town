// The street in front of a published home: walk ends, reach, and the count of walks with no street.
import { expect, test } from "bun:test";
import { linesOf, streetQuality, streetReach, walkEnds, walksWithoutStreet } from "../src/publish/street";

const road = {
  lines: [
    [
      [-50, 0],
      [50, 0],
    ] as [number, number][],
  ],
  reach_m: 7.5 / 2 + 1.8,
};

test("a walk's end is its last point, and a walk that stopped short has none", () => {
  const props = {
    "front_walk.paths": [
      {
        path: [
          [1, 2],
          [3, 4],
          [5, 6],
        ],
        reaches_sidewalk: true,
      },
      {
        path: [
          [1, 2],
          [3, 4],
        ],
        reaches_sidewalk: false,
      },
      { path: [[1, 2]], reaches_sidewalk: true },
    ],
  };
  expect(walkEnds(props)).toEqual([[5, 6]]);
  expect(walkEnds({})).toEqual([]);
});

test("reach is half the road plus its widest sidewalk, with a default width", () => {
  expect(
    streetReach({ "road.surface_width_m": 8, "road.sidewalk_left_m": 1, "road.sidewalk_right_m": 2 }),
  ).toBe(6);
  expect(streetReach({}, 7)).toBe(3.5);
});

test("a walk with no published street within reach is counted", () => {
  // One walk ends on the sidewalk of the road, one in open grass 20 m from it.
  expect(
    walksWithoutStreet(
      [
        [0, 5],
        [10, 20],
      ],
      [road],
    ),
  ).toBe(1);
  expect(
    streetQuality(
      [
        [0, 5],
        [10, 20],
      ],
      [road],
    ),
  ).toEqual({ walks: 2, without_street: 1 });
  expect(streetQuality([[0, 5]], [])).toEqual({ walks: 1, without_street: 1 });
  expect(streetQuality([], [road])).toEqual({ walks: 0, without_street: 0 });
});

test("a road cut short before a walk's end does not serve it", () => {
  const cut = {
    ...road,
    lines: [
      [
        [-50, 0],
        [-10, 0],
      ] as [number, number][],
    ],
  };
  expect(walksWithoutStreet([[30, 5]], [cut])).toBe(1);
  expect(walksWithoutStreet([[30, 5]], [road])).toBe(0);
});

test("lines come out of a line, several lines or a collection", () => {
  const a = [
    [0, 0],
    [1, 1],
  ];
  expect(linesOf({ type: "LineString", coordinates: a })).toEqual([a]);
  expect(linesOf({ type: "MultiLineString", coordinates: [a, a] })).toEqual([a, a]);
  expect(
    linesOf({
      type: "GeometryCollection",
      geometries: [
        { type: "Point", coordinates: [0, 0] },
        { type: "LineString", coordinates: a },
      ],
    }),
  ).toEqual([a]);
});
