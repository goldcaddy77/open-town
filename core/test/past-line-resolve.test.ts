// A far road is no road to the resolver: the kinds it takes a home's front, its walk, a pole's wires and the move of
// trees and poles off pavement from leave out a layer drawn only past the town line. Needs no database.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePastLinePack } from "../../tests/support/past-line-pack";
import { roadKindsOf } from "../src/resolve";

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
