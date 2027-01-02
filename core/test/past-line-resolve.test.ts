// A far road is no road to a home's front, its walk or a pole's wires: the kinds those are chosen from leave out a layer
// drawn only past the town line. It still holds the end of the town's own road where the two meet. Needs no database.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePastLinePack } from "../../tests/support/past-line-pack";
import { placeTown } from "../src/estimators/road-place";
import { placedRoadKindsOf, roadKindsOf } from "../src/resolve";

type Pt = [number, number];

const manifestOf = () => {
  const dir = mkdtempSync(join(tmpdir(), "opentown-past-line-kinds-"));
  try {
    writePastLinePack(dir, true);
    return JSON.parse(readFileSync(join(dir, "pack.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the road kinds a home's front, walk and wires are chosen from leave out a layer drawn only past the town line", () => {
  const manifest = manifestOf();
  const kinds = roadKindsOf([{ manifest }]);
  expect(kinds).not.toContain("far_road");
  // The town's own walkable roads that cross the line stay roads.
  expect(kinds.sort()).toEqual(["crossing_road", "weave_road"]);
});

test("a far layer whose kind another layer draws as a road keeps the kind", () => {
  const manifest = manifestOf();
  manifest.layers.push({
    ...manifest.layers[0],
    key: "town_far",
    entity_kind: "far_road",
    clip_to_town: undefined,
  });
  expect(roadKindsOf([{ manifest }])).toContain("far_road");
});

test("a far road holds the town's road still where they meet at the line, though the lots there lie off-centre", () => {
  const kinds = placedRoadKindsOf([{ manifest: manifestOf() }]);
  expect(kinds.sort()).toEqual(["crossing_road", "far_road", "weave_road"]);
  // The land between the lots is 14 m wide and its middle lies 1.5 m north of the recorded line.
  const lot = (n0: number, n1: number): Pt[] => [
    [-100, n0],
    [5, n0],
    [5, n1],
    [-100, n1],
    [-100, n0],
  ];
  const all = [
    {
      kind: "crossing_road",
      id: "town",
      width_m: 8,
      line: [
        [-100, 0],
        [0, 0],
      ] as Pt[],
    },
    {
      kind: "far_road",
      id: "far",
      width_m: 9,
      line: [
        [0, 0],
        [200, 0],
      ] as Pt[],
    },
  ];
  const step = (placed: string[]) => {
    const roads = all.filter((r) => placed.includes(r.kind));
    const out = placeTown({
      roads: roads.map(({ id, width_m, line }) => ({ id, width_m, lines: [line] })),
      lots: [lot(8.5, 40), lot(-40, -5.5)],
    });
    const lineOf = (id: string) => out.roads.get(id)?.lines[0] ?? all.find((r) => r.id === id)!.line;
    const [end, start] = [lineOf("town").at(-1)!, lineOf("far")[0]!];
    return Math.hypot(end[0] - start[0], end[1] - start[1]);
  };
  expect(step(kinds)).toBeLessThan(0.01);
  // Without the far road in the list the town's road moves to the middle of the land and leaves a step at the line.
  expect(step(roadKindsOf([{ manifest: manifestOf() }]))).toBeGreaterThan(1);
});
