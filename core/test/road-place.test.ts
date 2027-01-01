// Where a road's pavement is drawn, and what stands on it. An invented street: land from y = -6.25 to 6.25
// (12.5 m between the property lines), pavement 7.8 m wide, the recorded line 1.5 m north of the middle.
import { expect, test } from "bun:test";
import { estimateDoors, estimateWalks, type NearRoad } from "../src/estimators/entrances";
import {
  CLEARANCE_M,
  CURB_M,
  clearPavement,
  JOIN_TAPER_M,
  junctionsOf,
  MAX_SHIFT_M,
  onPavement,
  onSidewalk,
  placeRoad,
  placeTown,
  WALK_CLEARANCE_M,
} from "../src/estimators/road-place";
import { apronToPavementEdge, streetReach, walksWithoutStreet } from "../src/publish/street";

type Pt = [number, number];
const W = 7.8;
const line: Pt[] = [
  [-100, 1.5],
  [100, 1.5],
];
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
/** Lots on both sides of the land. */
const lots = [rect(-100, 6.25, 100, 40), rect(-100, -40, 100, -6.25)];
const ys = (l: Pt[]) => l.map((p) => p[1]);

test("a road 1.5 m off the middle of its land is drawn in the middle", () => {
  const p = placeRoad({ line, lots, width_m: W });
  expect(p.source).toBe("land");
  expect(p.line[Math.floor(p.line.length / 2)]![1]).toBeCloseTo(0, 1);
  // The recorded line is not touched.
  expect(line[0]).toEqual([-100, 1.5]);
});

/** A road on y = 0 with lots leaving `land` metres between them, their middle `off` metres north of the line. */
const landAround = (land: number, off: number): Pt[][] => [
  rect(-100, off + land / 2, 100, off + land / 2 + 40),
  rect(-100, off - land / 2 - 40, 100, off - land / 2),
];
const flat: Pt[] = [
  [-100, 0],
  [100, 0],
];

test("a road beside a parking area keeps its recorded line", () => {
  // 27 m of land for a 7.3 m road, its middle 4.9 m from the line: not the street's own land.
  const p = placeRoad({ line: flat, lots: landAround(27, 4.9), width_m: 7.3 });
  expect(p).toEqual({ line: flat, source: "line", shift_m: 0 });
  // Not cut to the limit either: land of fair width whose middle lies past the limit is dropped too.
  const far = placeRoad({ line: flat, lots: landAround(12, 4.9), width_m: 7.3 });
  expect(far).toEqual({ line: flat, source: "line", shift_m: 0 });
  // No tree or pole beside the recorded pavement stands on it.
  const drawn = [{ line: p.line, width_m: 7.3 }];
  for (const t of [
    [0, 4],
    [10, -4.5],
    [-20, 8],
  ] as Pt[]) {
    const c = clearPavement(t, drawn);
    expect(onPavement(c.status === "moved" ? c.to : t, drawn)).toBe(false);
  }
});

test("streets whose land is about the road's own width still move to the middle of it", () => {
  const rows: [number, number, number][] = [
    [7.9, 12.5, 1.3],
    [7.3, 12.9, 0.8],
    [7.9, 12.3, 2.8],
    [11, 17.7, 0.2],
  ];
  for (const [width, land, off] of rows) {
    const p = placeRoad({ line: flat, lots: landAround(land, off), width_m: width });
    expect(p.source).toBe("land");
    const mid = p.line[Math.floor(p.line.length / 2)]![1];
    expect(mid).toBeCloseTo(off, 1);
    const drawn = [{ line: p.line, width_m: width }];
    for (const t of [
      [0, off + width / 2 + 1],
      [15, off - width / 2 - 1],
    ] as Pt[])
      expect(onPavement(t, drawn)).toBe(false);
    // A thing on the drawn pavement is moved clear of it.
    const c = clearPavement([5, off + 1], drawn);
    expect(c.status === "moved" && onPavement(c.to, drawn)).toBe(false);
  }
});

test("a road with too few good measures stays on its recorded line", () => {
  // Good land over only the first 20 m of a 200 m road; the rest is a wide lot.
  const lotsFew = [rect(-100, 6.25, -80, 40), rect(-100, -40, -80, -6.25)];
  expect(placeRoad({ line: flat, lots: lotsFew, width_m: 7.8 })).toEqual({
    line: flat,
    source: "line",
    shift_m: 0,
  });
});

test("a recorded pavement edge still wins over land that is dropped", () => {
  const edges: Pt[][] = [
    [
      [-100, -2],
      [100, -2],
    ],
    [
      [-100, 5],
      [100, 5],
    ],
  ];
  const p = placeRoad({ line: flat, edges, lots: landAround(27, 4.9), width_m: 7.3 });
  expect(p.source).toBe("edges");
  expect(p.line[1]![1]).toBeCloseTo(1.5, 1);
});

test("trees on both sides of the drawn road stand clear of it", () => {
  const trees: Pt[] = [
    [0, 4.4],
    [20, -4.4],
    [-30, 4.5],
  ];
  const drawn = [{ line: placeRoad({ line, lots, width_m: W }).line, width_m: W }];
  for (const t of trees) expect(onPavement(t, drawn)).toBe(false);
  // Against the line as recorded the north tree would have stood on the pavement.
  expect(onPavement(trees[0]!, [{ line, width_m: W }])).toBe(true);
});

test("each source is tried in order: outline, edges, land, line", () => {
  const outline = [rect(-100, -3.4, 100, 4.4)]; // middle at y = 0.5
  const edges: Pt[][] = [
    [
      [-100, -2],
      [100, -2],
    ],
    [
      [-100, 3],
      [100, 3],
    ],
  ]; // middle at y = 0.5 too, but another source
  const both = placeRoad({ line, outlines: outline, edges, lots, width_m: W });
  expect(both.source).toBe("outline");
  expect(both.line[1]![1]).toBeCloseTo(0.5, 1);
  const edgesOnly = placeRoad({ line, edges, lots, width_m: W });
  expect(edgesOnly.source).toBe("edges");
  expect(edgesOnly.line[1]![1]).toBeCloseTo(0.5, 1);
  expect(placeRoad({ line, lots, width_m: W }).source).toBe("land");
  const none = placeRoad({ line, width_m: W });
  expect(none).toEqual({ line, source: "line", shift_m: 0 });
});

test("a source that measures nothing falls through to the next", () => {
  const far = [rect(500, 500, 600, 510)];
  expect(placeRoad({ line, outlines: far, lots, width_m: W }).source).toBe("land");
});

test("a road keeps its place where another crosses it, and the two still meet", () => {
  const side: Pt[] = [
    [0, -50],
    [0, 1.5],
    [0, 50],
  ];
  const joins = junctionsOf(line, [side]);
  expect(joins.length).toBeGreaterThan(0);
  const p = placeRoad({ line: [...line.slice(0, 1), [0, 1.5], ...line.slice(1)], lots, width_m: W, joins });
  const at0 = p.line.find((q) => q[0] === 0)!;
  expect(at0[1]).toBeCloseTo(1.5, 6);
  // Far from the crossing the road is in the middle; between, the shift grows evenly.
  const far = p.line[p.line.length - 1]!;
  expect(far[1]).toBeCloseTo(0, 1);
  // The other road's own end on this one is also a join.
  expect(junctionsOf(side.slice(0, 2), [line]).length).toBeGreaterThan(0);
  expect(JOIN_TAPER_M).toBeGreaterThan(0);
});

test("a corner or a side street opening in the lots does not throw the road sideways", () => {
  // The north lots stop for a 10 m side street at x = 0..10, and a deep corner lot juts in at x = 40..45.
  const north = [rect(-100, 6.25, -0.1, 40), rect(10.1, 6.25, 100, 40)];
  const jut = rect(40, 4, 45, 6.25);
  const gappy = [...north, jut, rect(-100, -40, 100, -6.25)];
  const p = placeRoad({ line, lots: gappy, width_m: W });
  const worst = Math.max(...ys(p.line).map((y) => Math.abs(y - 1.5)));
  expect(worst).toBeLessThanOrEqual(MAX_SHIFT_M + 1e-9);
  // Smooth: no vertex jumps more than half a metre from its neighbour.
  for (let i = 1; i < p.line.length; i++)
    expect(Math.abs(p.line[i]![1] - p.line[i - 1]![1])).toBeLessThan(0.5);
  // The drawn road stays within a metre of the middle all along.
  for (const y of ys(p.line)) expect(Math.abs(y)).toBeLessThan(1.2);
});

test("a missing parcel on one side leaves the road where it was recorded", () => {
  const p = placeRoad({ line, lots: [rect(-100, -40, 100, -6.25)], width_m: W });
  // One side measures nothing: nothing to take the middle of.
  expect(p).toEqual({ line, source: "line", shift_m: 0 });
  // A parcel missing over the east half: the shift there fades out instead of holding, and stays limited.
  const half = [rect(-100, 6.25, 0, 40), rect(-100, -40, 100, -6.25)];
  const q = placeRoad({ line, lots: half, width_m: W });
  const east = q.line.at(-1)!;
  expect(east[1]).toBeCloseTo(1.5, 1);
  // Where both sides are measured it is still centred.
  expect(q.line[0]![1]).toBeCloseTo(0, 0);
  for (const pt of q.line) expect(Math.abs(pt[1] - 1.5)).toBeLessThanOrEqual(MAX_SHIFT_M + 1e-9);
});

test("a tree on the pavement is moved to the strip beside the curb, keeping its place along the road", () => {
  const road = [
    {
      line: [
        [-50, 0],
        [50, 0],
      ] as Pt[],
      width_m: W,
    },
  ];
  const c = clearPavement([10, 3], road);
  expect(c.status).toBe("moved");
  if (c.status !== "moved") return;
  expect(c.to[0]).toBeCloseTo(10, 6);
  expect(c.to[1]).toBeCloseTo(W / 2 + CLEARANCE_M, 6);
  expect(onPavement(c.to, road)).toBe(false);
  // The south side moves south.
  const s = clearPavement([-5, -3.2], road);
  expect(s.status === "moved" && s.to[1]).toBeCloseTo(-(W / 2 + CLEARANCE_M), 6);
});

test("a tree too far in is left out, and one already clear does not move", () => {
  const road = [
    {
      line: [
        [-50, 0],
        [50, 0],
      ] as Pt[],
      width_m: W,
    },
  ];
  expect(clearPavement([0, 0.3], road).status).toBe("left_out");
  expect(clearPavement([0, W / 2 + 0.1], road)).toEqual({ status: "clear" });
  expect(clearPavement([0, 20], road)).toEqual({ status: "clear" });
  expect(clearPavement([0, 1], [])).toEqual({ status: "clear" });
});

test("a spot beside the curb that is another road's pavement is left out", () => {
  const roads = [
    {
      line: [
        [-50, 0],
        [50, 0],
      ] as Pt[],
      width_m: W,
    },
    {
      line: [
        [10, -50],
        [10, 50],
      ] as Pt[],
      width_m: W,
    },
  ];
  // Beside the curb of the first road, inside the second road's pavement.
  expect(clearPavement([8, 3], roads).status).toBe("left_out");
});

test("front walks, aprons and sidewalks still meet the road after it shifts", () => {
  // A house on the south side, 8 m from the recorded line, facing north; the road is drawn 1.5 m south of it.
  const drawn = placeRoad({ line, lots, width_m: W }).line;
  const house: Pt[] = rect(-6, -18, 6, -8);
  const road = (l: Pt[]): NearRoad => ({
    line: l,
    surface_width_m: W,
    sidewalk_left_m: 1.8,
    sidewalk_right_m: 1.8,
  });
  const walkTo = (l: Pt[]) => {
    const input = {
      ring: house,
      front_bearing_deg: 0,
      homes: [{ span: null }],
      others: [],
      roads: [road(l)],
      foundation_m: 0.6,
    };
    const [w] = estimateWalks(input, estimateDoors(input));
    return w!;
  };
  const w = walkTo(drawn);
  expect(w.reaches_sidewalk).toBe(true);
  // The walk ends at the sidewalk's outer edge of the road as drawn, not as recorded.
  const end = w.path.at(-1)!;
  const edge = W / 2 + 1.8;
  expect(end[1]).toBeCloseTo(-edge, 1);
  expect(
    walksWithoutStreet(
      [end],
      [{ lines: [drawn], reach_m: streetReach({ "road.surface_width_m": W, "road.sidewalk_left_m": 1.8 }) }],
    ),
  ).toBe(0);
  // The apron ends at the drawn pavement's edge: W / 2 short of the drawn line, which lies this far from its start.
  const gap = -13 - drawn[0]![1];
  expect(
    apronToPavementEdge(
      4,
      [0, 1.5 - W / 2],
      [{ recorded: [line], drawn: [drawn], half_width_m: W / 2 }],
      20,
      [0, -13],
    ),
  ).toBeCloseTo(Math.abs(gap) - W / 2, 1);
});

test("a whole invented town: the road is drawn in the middle, its trees are clear, and none is left on the pavement", () => {
  const trees = [
    { id: "n", at: [0, 4.4] as Pt },
    { id: "s", at: [20, -4.4] as Pt },
    { id: "w", at: [-40, 4.2] as Pt },
  ];
  const out = placeTown({ roads: [{ id: "road", lines: [line], width_m: W }], lots, things: trees });
  expect(out.roads.get("road")?.source).toBe("land");
  const drawn = out.roads.get("road")!.lines.map((l) => ({ line: l, width_m: W }));
  // Nothing stands on the pavement as drawn: the count the release reports is zero.
  expect(trees.filter((t) => onPavement(t.at, drawn))).toHaveLength(0);
  expect(out.things.size).toBe(0);
  // A tree on the drawn pavement is moved; the recorded point stays with the caller.
  const more = placeTown({
    roads: [{ id: "road", lines: [line], width_m: W }],
    lots,
    things: [...trees, { id: "in", at: [10, 2.8] }, { id: "mid", at: [10, 0.2] }],
  });
  expect(more.things.get("in")?.status).toBe("moved");
  expect(more.things.get("mid")?.status).toBe("left_out");
  expect(more.things.has("n")).toBe(false);
});

test("an outline measures only inside itself: a street between two outlined ones falls through to the land", () => {
  const between: Pt[] = [
    [-100, 2],
    [100, 2],
  ];
  const outlines = [rect(-100, 10, 100, 18), rect(-100, -18, 100, -10)];
  const p = placeRoad({
    line: between,
    outlines,
    lots: [rect(-100, 6.25, 100, 40), rect(-100, -40, 100, -6.25)],
    width_m: W,
  });
  expect(p.source).toBe("land");
});

test("a pavement outline with a hole measures the hole's side too", () => {
  // One pavement polygon from y = -20 to 20 with a block cut out from y = 6 to 20: its curb is at y = 6.
  const outer = rect(-100, -6, 100, 20);
  const hole = rect(-100, 6, 100, 20);
  const p = placeRoad({
    line: [
      [-100, 1.5],
      [100, 1.5],
    ],
    outlines: [outer, hole],
    width_m: W,
  });
  expect(p.source).toBe("outline");
  expect(p.line[Math.floor(p.line.length / 2)]![1]).toBeCloseTo(0, 1);
});

test("a thing near a narrow neighbouring road is not moved onto it", () => {
  const out = placeTown({
    roads: [
      {
        id: "a",
        lines: [
          [
            [-50, 0],
            [50, 0],
          ],
        ],
        width_m: W,
      },
      {
        id: "b",
        lines: [
          [
            [-50, 5.5],
            [50, 5.5],
          ],
        ],
        width_m: 3,
      },
    ],
    things: [{ id: "t", at: [0, 2.4] }],
  });
  const c = out.things.get("t");
  expect(c?.status).toBe("left_out");
});

test("a road met by several crossings at one place keeps no repeated vertex", () => {
  const joins = junctionsOf(line, [
    [
      [0, -10],
      [0, 10],
    ],
    [
      [0, 1.5],
      [0, 30],
    ],
    [],
  ]);
  const p = placeRoad({ line, lots, width_m: W, joins });
  for (let i = 1; i < p.line.length; i++) expect(p.line[i]).not.toEqual(p.line[i - 1]);
});

// Sidewalks: an invented road along y = 0, pavement 7.8 m wide (to y = 3.9), a 0.15 m curb, then the walk 1.8 m wide on the north side.
const WALK = 1.8;
const east: Pt[] = [
  [-100, 0],
  [100, 0],
];
const northWalk = (strip = 0) => [{ line: east, width_m: W, walk_left_m: WALK, strip_left_m: strip }];

test("a tree in a sidewalk with no strip moves to the lawn side, 0.3 m clear of the walk's edge", () => {
  const c = clearPavement([10, 5], northWalk());
  expect(c.status).toBe("moved");
  if (c.status !== "moved") return;
  expect(c.to[0]).toBeCloseTo(10, 5);
  expect(c.to[1]).toBeCloseTo(W / 2 + CURB_M + WALK + WALK_CLEARANCE_M, 5);
  expect(onSidewalk(c.to, northWalk())).toBe(false);
});

test("a tree in a sidewalk with a strip moves to the strip by the shortest way", () => {
  const roads = northWalk(1.5);
  // The walk now runs from 5.55 to 7.35; the strip from 4.05 to 5.55.
  const c = clearPavement([10, 6], roads);
  expect(c.status).toBe("moved");
  if (c.status !== "moved") return;
  expect(c.to[1]).toBeCloseTo(W / 2 + CURB_M + 1.5 - WALK_CLEARANCE_M, 5);
  expect(c.by_m).toBeLessThan(1);
  expect(onSidewalk(c.to, roads)).toBe(false);
  expect(onPavement(c.to, roads)).toBe(false);
});

test("a tree already clear of the pavement and the sidewalk does not move", () => {
  expect(clearPavement([10, 8], northWalk()).status).toBe("clear");
  expect(clearPavement([10, 5], northWalk(1.5)).status).toBe("clear"); // in the strip
  expect(clearPavement([10, -5], northWalk()).status).toBe("clear"); // the side with no walk
});

test("a tree on a pavement with a walk beside it goes past the walk, and one too deep is left out", () => {
  const out = placeTown({
    roads: [{ id: "r", lines: [east], width_m: W, walk_left_m: WALK }],
    things: [
      { id: "walk", at: [0, 5] },
      { id: "deep", at: [30, 2] },
      { id: "clear", at: [60, 9] },
    ],
  });
  expect(out.things.get("walk")?.status).toBe("moved");
  expect(out.things.get("deep")?.status).toBe("left_out");
  expect(out.things.has("clear")).toBe(false);
});

test("past the end of a side street, the opposite side of the street it meets is not its sidewalk", () => {
  const side = {
    line: [
      [-100, 0],
      [0, 0],
    ] as Pt[],
    width_m: W,
    walk_left_m: WALK,
  };
  const main = {
    line: [
      [0, -100],
      [0, 100],
    ] as Pt[],
    width_m: W,
    walk_right_m: 0,
  };
  expect(onSidewalk([4.3, 1], [side, main])).toBe(false);
  expect(clearPavement([4.3, 1], [side, main])).toEqual({ status: "clear" });
  // Beside the side street itself the walk still counts.
  expect(onSidewalk([-10, 5], [side])).toBe(true);
});

test("when the nearest spot is another road's, the next spot is taken", () => {
  // A tree on the pavement, a 0.7 m strip and a 0.5 m walk beside it; a cross street ends over the strip spot.
  const roads = [
    { line: east, width_m: W, walk_left_m: 0.5, strip_left_m: 0.7 },
    {
      line: [
        [16, -100],
        [16, 3.5],
      ] as Pt[],
      width_m: 8.2,
    },
  ];
  const c = clearPavement([12, 3.8], roads);
  expect(c.status).toBe("moved");
  if (c.status === "moved") {
    expect(onPavement(c.to, roads)).toBe(false);
    expect(onSidewalk(c.to, roads)).toBe(false);
  }
});

test("trees of a group never end within 1 m: the move keeps its distance or the lower ranked tree is left out", () => {
  const road = {
    id: "road",
    lines: [
      [
        [-50, 0],
        [50, 0],
      ] as Pt[],
    ],
    width_m: W,
  };
  // `mover` stands on the pavement and would be put 0.8 m off it, 0.9 m from `beside`, which was 1.7 m away before.
  const mover = { id: "m", at: [0, 3.5] as Pt };
  const beside = { id: "z", at: [0, 5.2] as Pt };
  const place = (m: object, b: object, fixed: { group: string; at: Pt }[] = []) =>
    placeTown({
      roads: [road],
      things: [
        { ...mover, ...m },
        { ...beside, ...b },
      ],
      fixed,
    });
  // The same rank: the lower id stays, so the mover is moved and the other tree gives way.
  const tied = place({ group: "t" }, { group: "t" });
  expect(tied.things.get("m")?.status).toBe("moved");
  expect(tied.things.get("z")).toEqual({ status: "left_out", by_m: 0 });
  // More facts win over the lower id: the tree beside stays and the mover has no spot that keeps the distance.
  const richer = place({ group: "t", facts: 1 }, { group: "t", facts: 5 });
  expect(richer.things.get("m")?.status).toBe("left_out");
  expect(richer.things.has("z")).toBe(false);
  // A tree placed by hand is never moved: the mover keeps its distance from it.
  expect(place({ group: "t" }, {}, [{ group: "t", at: [0, 4.6] }]).things.get("m")?.status).toBe("left_out");
  // Another group (a pole beside a tree) or none: the move is as before.
  expect(place({ group: "t" }, { group: "p" }).things.get("m")?.status).toBe("moved");
  expect(place({}, {}).things.size).toBe(1);

  // With a strip and a sidewalk the nearest spot (in the strip) is taken by a tree placed by hand: the move
  // goes to the next spot, past the sidewalk, instead of leaving the tree out.
  const walked = { ...road, walk_left_m: 1.5, walk_right_m: 1.5, strip_left_m: 2, strip_right_m: 2 };
  const onWalk = (fixed: { group: string; at: Pt }[]) =>
    placeTown({ roads: [walked], things: [{ id: "m", at: [0, 6.5], group: "t" }], fixed }).things.get("m");
  expect(onWalk([])).toMatchObject({ status: "moved", to: [0, 5.75] });
  expect(onWalk([{ group: "t", at: [0, 5.2] }])).toMatchObject({ status: "moved", to: [0, 7.85] });
});
