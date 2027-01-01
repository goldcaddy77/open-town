// The street in front of a published home: walk ends, reach, and the count of walks with no street.
import { expect, test } from "bun:test";
import { nearOnLine } from "../src/estimators/entrances";
import { onPavement, onSidewalk } from "../src/estimators/road-place";
import {
  apronAfterShift,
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

test("an apron follows the road: longer when the road moves away, shorter when it comes nearer", () => {
  const recorded: [number, number][][] = [
    [
      [-50, 10],
      [50, 10],
    ],
  ];
  const away: [number, number][][] = [
    [
      [-50, 11.5],
      [50, 11.5],
    ],
  ];
  const near: [number, number][][] = [
    [
      [-50, 8.5],
      [50, 8.5],
    ],
  ];
  expect(apronAfterShift(3, [0, 0], [{ recorded, drawn: away }])).toBe(4.5);
  expect(apronAfterShift(3, [0, 0], [{ recorded, drawn: near }])).toBe(1.5);
  expect(apronAfterShift(1, [0, 0], [{ recorded, drawn: near }])).toBe(0);
  expect(apronAfterShift(3, [0, 0], [])).toBe(3);
  // A road moved elsewhere in town says nothing of a house on an unmoved road.
  const far: [number, number][][] = [
    [
      [-50, 200],
      [50, 200],
    ],
  ];
  const farMoved: [number, number][][] = [
    [
      [-50, 202],
      [50, 202],
    ],
  ];
  expect(
    apronAfterShift(
      2,
      [0, 0],
      [
        { recorded, drawn: recorded },
        { recorded: far, drawn: farMoved },
      ],
    ),
  ).toBe(2);
});

test("an apron follows the street at the drive's end, not the one nearest the house's origin", () => {
  const front: [number, number][][] = [
    [
      [-50, 14],
      [50, 14],
    ],
  ];
  const frontMoved: [number, number][][] = [
    [
      [-50, 16],
      [50, 16],
    ],
  ];
  const side: [number, number][][] = [
    [
      [11, -50],
      [11, 50],
    ],
  ];
  const roads = [
    { recorded: front, drawn: frontMoved },
    { recorded: side, drawn: side },
  ];
  // The drive ends at the front street (y = 14), though the side street is nearer the origin.
  expect(apronAfterShift(2, [0, 14], roads, 20, [0, 12])).toBe(4);
  // A deep set-back: the apron ends near the road though the origin is out of reach.
  expect(
    apronAfterShift(
      3.1,
      [0, 18.1],
      [
        {
          recorded: [
            [
              [-50, 22],
              [50, 22],
            ],
          ],
          drawn: [
            [
              [-50, 22],
              [50, 22],
            ],
          ],
        },
      ],
      20,
      [0, 15],
    ),
  ).toBe(3.1);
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
