// The town's street tree heights are guesses: a laser height must beat them whatever the dates say.
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Method } from "@opentown/contracts";
import { loadPack } from "../src/packs";
import { type Candidate, pick } from "../src/resolve/pick";

const ROOT = join(import.meta.dir, "../..");

const layer = loadPack(join(ROOT, "packs/ma-arlington-trees")).manifest.layers!.find(
  (l) => l.key === "trees",
)!;
const heightMethod: Method = layer.fields["tree.height_m"]!.method ?? layer.method;

const claim = (id: string, over: Partial<Candidate>): Candidate => ({
  id,
  value: 10,
  method: "measured",
  confidence: "medium",
  precedence: 50,
  as_of: "2021-06-01",
  source_key: null,
  ...over,
});

test("the town list height is read as an estimate, not a recorded fact", () => {
  expect(heightMethod).toBe("estimated");
});

test("a tree with both heights shows the laser height even when the town list is newer and stronger-ranked pack", () => {
  const town = claim("town", { value: 14.7, method: heightMethod, precedence: 90, as_of: "2026-10-01" });
  const laser = claim("laser", { value: 10, method: "measured" });
  const w = pick([town, laser])!;
  expect(w.id).toBe("laser");
  expect(w.value).toBe(10);
  expect(w.disputed).toBe(false);
});

test("a tree with only the town list height still shows it, as an estimate", () => {
  const w = pick([claim("town", { value: 14.7, method: heightMethod })])!;
  expect(w.value).toBe(14.7);
  expect(w.method).toBe("estimated");
});
