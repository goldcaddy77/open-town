import { expect, test } from "bun:test";
import { type Door, type EntranceInput, estimateWalks, nearOnLine } from "../src/estimators/entrances";
import { DEFAULT_WIRES, estimateWires, type WirePole } from "../src/estimators/wires";
import { boxOf } from "../src/resolve/grid";
import { buildRoadGrid, nearRoads, type RoadRow } from "../src/resolve/roads";

type Pt = [number, number];
const row = (id: string, line: Pt[], surface: number | null = null): RoadRow => ({
  id,
  stable_key: `road-${id}`,
  kind: "road",
  lines: [line],
  surface_width_m: surface,
  sidewalk_left_m: null,
  sidewalk_right_m: null,
});
const near = (rows: RoadRow[], at: Pt) => nearRoads(buildRoadGrid(rows), boxOf([at]), 60);

test("a pole at the shared end of two roads gets the same wires whichever road row comes first", () => {
  // Two roads meet at (0,0): one runs east, one runs north. The pole at (-3,-3) is the same distance from both.
  const rows = [
    row("a", [
      [0, 0],
      [50, 0],
    ]),
    row("b", [
      [0, 0],
      [0, 50],
    ]),
  ];
  const at: Record<string, Pt> = { tie: [-3, -3], onA: [20, -3], onB: [-3, 20] };
  const tieTo = (id: string) =>
    nearOnLine(at.tie!, near(rows, at.tie!).find((r) => r.entity_id === id)!.line)!.d;
  expect(tieTo("a")).toBe(Math.hypot(3, 3));
  expect(tieTo("b")).toBe(Math.hypot(3, 3));
  const run = (rs: RoadRow[]) => {
    const poles: WirePole[] = Object.entries(at).map(([key, p]) => ({
      entity_id: key,
      stable_key: key,
      at: p,
      roads: near(rs, p),
      values: {},
    }));
    return estimateWires(poles, DEFAULT_WIRES, (p) => p);
  };
  const forward = run(rows);
  // The tie pole takes road "a", so it is wired to the pole beside that road, 23 m away.
  expect(forward.get("tie")?.["pole:onA:primary"]).toEqual({
    to: [20, -3],
    from_h_m: 8.2,
    to_h_m: 8.2,
    sag_m: 0.46,
    kind: "primary",
    n: 3,
  });
  expect([...forward.keys()]).toEqual(["tie"]);
  expect(JSON.stringify([...run([...rows].reverse())])).toBe(JSON.stringify([...forward]));
  expect(near([...rows].reverse(), at.tie!).map((r) => r.entity_id)).toEqual(["a", "b"]);
});

test("a house as far from two roads of different widths gets the same front walk in either row order", () => {
  // The house stands midway between a narrow road to the south and a wide one to the north.
  const rows = [
    row(
      "narrow",
      [
        [-40, 30.6],
        [40, 30.6],
      ],
      6,
    ),
    row(
      "wide",
      [
        [-40, 60.6],
        [40, 60.6],
      ],
      14,
    ),
  ];
  const door: Door = { home: 0, e: 0, n: 46, bearing_deg: 180, steps: 0, rise_m: 0 };
  const walks = (rs: RoadRow[]) => {
    const input: EntranceInput = {
      ring: [
        [-5, 46],
        [5, 46],
        [5, 54],
        [-5, 54],
        [-5, 46],
      ],
      others: [],
      roads: near(rs, [0, 50]),
      front_bearing_deg: 180,
      homes: [{ span: null }],
      foundation_m: 0,
    };
    return estimateWalks(input, [door]);
  };
  const [a, b] = near(rows, [0, 50]);
  expect(nearOnLine([0, 45.6], a!.line)!.d).toBe(nearOnLine([0, 45.6], b!.line)!.d);
  // It walks to the edge of the narrow road, 3 m from its line.
  expect(walks(rows)).toEqual([
    {
      home: 0,
      path: [
        [0, 46],
        [0, 45.6],
        [0, 33.6],
      ],
      reaches_sidewalk: true,
    },
  ]);
  expect(walks([...rows].reverse())).toEqual(walks(rows));
  expect(near([...rows].reverse(), [0, 50]).map((r) => r.entity_id)).toEqual(["narrow", "wide"]);
});
