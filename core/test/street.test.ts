// The street in front of a published home: walk ends, reach, and the count of walks with no street.
import { expect, test } from "bun:test";
import { nearOnLine } from "../src/estimators/entrances";
import { onPavement, onSidewalk } from "../src/estimators/road-place";
import {
  apronToPavementEdge,
  halfWidthOf,
  linesOf,
  STREET_SLACK_M,
  streetQuality,
  streetReach,
  thingsOnPavement,
  thingsOnSidewalk,
  walkEnds,
  walksWithoutStreet,
} from "../src/publish/street";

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
  ).toMatchObject({ walks: 2, without_street: 1 });
  expect(streetQuality([[0, 5]], [])).toMatchObject({ walks: 1, without_street: 1 });
  expect(streetQuality([], [road])).toMatchObject({ walks: 0, without_street: 0 });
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

test("the quality counts what stands on the pavement, what was moved and what was left out", () => {
  const paved = { ...road, surface_m: 7.8 };
  // One tree on the pavement, one beside the curb.
  expect(
    thingsOnPavement(
      [
        [0, 2],
        [0, 4.3],
      ],
      [paved],
    ),
  ).toBe(1);
  const q = streetQuality([], [paved], {
    points: [
      [0, 4.3],
      [10, -4.3],
    ],
    placed: { moved: 3, left_out_keys: ["a", "b"] },
  });
  expect(q).toEqual({
    walks: 0,
    without_street: 0,
    on_pavement: 0,
    on_sidewalk: 0,
    moved: 3,
    left_out: 2,
    left_out_keys: ["a", "b"],
    unwired: 0,
    unwired_keys: [],
    too_far: 0,
    too_far_keys: [],
  });
  // What stands on a sidewalk is counted beside what stands on the pavement; unwired houses are listed.
  const walked = { ...paved, surface_m: 7.8, walk_left_m: 1.8 };
  expect(
    streetQuality(
      [],
      [walked],
      {
        points: [
          [0, 5],
          [10, 2],
          [20, 9],
        ],
        placed: { moved: 0, left_out_keys: [] },
      },
      ["h1"],
    ),
  ).toMatchObject({ on_pavement: 1, on_sidewalk: 1, unwired: 1, unwired_keys: ["h1"] });
});

test("an apron ends at the drawn pavement's edge, whatever length the model held and whether or not the road moved", () => {
  const recorded: [number, number][][] = [
    [
      [-50, 10],
      [50, 10],
    ],
  ];
  const at = (y: number): [number, number][][] => [
    [
      [-50, y],
      [50, y],
    ],
  ];
  // Paving starts at y = 0; the pavement is 3 m wide, so its edge is 1.5 m before the line.
  const pair = (drawn: [number, number][][]) => ({ recorded, drawn, half_width_m: 1.5 });
  // Moved away, moved nearer, not moved: the model's apron meets the recorded edge (8.5 m out).
  expect(apronToPavementEdge(8.5, [0, 8.5], [pair(at(11.5))], 20, [0, 0])).toBe(10);
  expect(apronToPavementEdge(8.5, [0, 8.5], [pair(at(8.5))], 20, [0, 0])).toBe(7);
  expect(apronToPavementEdge(8.5, [0, 8.5], [pair(recorded)], 20, [0, 0])).toBe(8.5);
  // A model 0.3 m too long or too short ends at the same place, moved or not.
  expect(apronToPavementEdge(8.8, [0, 8.8], [pair(at(11.5))], 20, [0, 0])).toBe(10);
  expect(apronToPavementEdge(8.2, [0, 8.2], [pair(at(11.5))], 20, [0, 0])).toBe(10);
  expect(apronToPavementEdge(8.8, [0, 8.8], [pair(recorded)], 20, [0, 0])).toBe(8.5);
  expect(apronToPavementEdge(8.2, [0, 8.2], [pair(recorded)], 20, [0, 0])).toBe(8.5);
  // A drive turned off square to the road is paved along its own direction, to the edge.
  for (const deg of [10, 30]) {
    const a = (deg * Math.PI) / 180;
    const end: [number, number] = [8.5 * Math.tan(a), 8.5];
    const along = 8.5 / Math.cos(a);
    expect(
      apronToPavementEdge(along + 0.3, [end[0] * 1.03, end[1] * 1.03], [pair(recorded)], 20, [0, 0]),
    ).toBeCloseTo(along, 1);
  }
  // A road in the way of the paving's start leaves no apron.
  expect(apronToPavementEdge(8.5, [0, 8.5], [pair(at(1))], 20, [0, 0])).toBe(0);
  // No street near: the apron is left as it was.
  expect(apronToPavementEdge(3, [0, 0], [])).toBe(3);
  // An apron that stops well short of the street is left as it was.
  expect(apronToPavementEdge(2, [0, 2], [pair(recorded)], 20, [0, 0])).toBe(2);
  // An apron that runs past the recorded edge reaches the street, however far past: 1.6 m over a wide road's edge.
  const wide = { recorded, drawn: recorded, half_width_m: 3 };
  expect(apronToPavementEdge(8.6, [0, 8.6], [wide], 20, [0, 0])).toBe(7);
  expect(apronToPavementEdge(8.4, [0, 8.4], [wide], 20, [0, 0])).toBe(7);
  // A road elsewhere in town says nothing of a house on another road.
  const far = { recorded: at(200), drawn: at(202), half_width_m: 1.5 };
  expect(apronToPavementEdge(2, [0, 0], [far])).toBe(2);
  expect(apronToPavementEdge(8.5, [0, 8.5], [pair(recorded), far])).toBe(8.5);
});

test("an apron follows the street at the drive's end, not the one nearest the house's origin", () => {
  const front: [number, number][][] = [
    [
      [-50, 16],
      [50, 16],
    ],
  ];
  const frontWas: [number, number][][] = [
    [
      [-50, 14],
      [50, 14],
    ],
  ];
  const side: [number, number][][] = [
    [
      [11, -50],
      [11, 50],
    ],
  ];
  const roads = [
    { recorded: frontWas, drawn: front, half_width_m: 2 },
    { recorded: side, drawn: side, half_width_m: 2 },
  ];
  // The drive ends at the front street (recorded edge y = 12, drawn edge y = 14), though the side street is nearer the origin.
  expect(apronToPavementEdge(2, [0, 12], roads, 20, [0, 10])).toBe(4);
  // A deep set-back: the apron ends near the road though the origin is out of reach.
  const deep: [number, number][][] = [
    [
      [-50, 22],
      [50, 22],
    ],
  ];
  expect(
    apronToPavementEdge(4.8, [0, 19.8], [{ recorded: deep, drawn: deep, half_width_m: 2 }], 20, [0, 15]),
  ).toBe(5);
});

import { housesWithoutDrop } from "../src/publish/drops";

test("houses with no service drop and not already listed as unwired are the too-far ones", () => {
  const f = (spans: Record<string, unknown>) => ({ properties: { "wire.spans": spans } }) as never;
  const feats = [f({ "building:a:service_drop": {}, "pole:x:primary": {} })];
  expect(housesWithoutDrop(feats, ["a", "b", "c"], ["c"])).toEqual(["b"]);
});

test("a house whose drop a person removed is not counted as too far", () => {
  expect(housesWithoutDrop([], ["r", "z"], [], ["r"])).toEqual(["z"]);
});

test("a whole town's streets are looked up by place, with the same counts as asking every street", () => {
  // A small generator, the same on every run.
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const at = (): [number, number] => [rnd() * 3000, rnd() * 3000];
  const streets = Array.from({ length: 400 }, () => {
    const a = at();
    const line = [a, [a[0] + (rnd() - 0.5) * 300, a[1] + (rnd() - 0.5) * 300] as [number, number]];
    const left = rnd() < 0.5 ? 0 : 1.8;
    const right = rnd() < 0.5 ? 0 : 2.4;
    return {
      lines: [line],
      reach_m: 3.9 + Math.max(left, right),
      surface_m: 7.8,
      walk_left_m: left,
      walk_right_m: right,
    };
  });
  const points = Array.from({ length: 3000 }, at);
  const roads = streets.map((s) => ({
    line: s.lines[0]!,
    width_m: s.surface_m,
    walk_left_m: s.walk_left_m,
    walk_right_m: s.walk_right_m,
  }));
  const paved = points.filter((p) => onPavement(p, roads)).length;
  const walked = points.filter((p) => onSidewalk(p, roads)).length;
  expect(paved).toBeGreaterThan(20);
  expect(walked).toBeGreaterThan(5);
  expect(thingsOnPavement(points, streets)).toBe(paved);
  expect(thingsOnSidewalk(points, streets)).toBe(walked);
  const unserved = points.filter(
    (p) => !streets.some((s) => nearOnLine(p, s.lines[0]!)!.d <= s.reach_m + STREET_SLACK_M),
  );
  expect(walksWithoutStreet(points, streets)).toBe(unserved.length);
});

test("a road's half width is its recorded width, or the default when none is recorded", () => {
  expect(halfWidthOf(9, 7)).toBe(4.5);
  expect(halfWidthOf(undefined, 7)).toBe(3.5);
  expect(halfWidthOf(null, 7)).toBe(3.5);
  expect(halfWidthOf(0, 7)).toBe(3.5);
  expect(halfWidthOf("9", 7)).toBe(3.5);
});
