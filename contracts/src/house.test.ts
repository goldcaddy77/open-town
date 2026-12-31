import { expect, test } from "bun:test";
import {
  dropHidden,
  HomeFrame,
  House,
  mergePatches,
  mirrorPart,
  PART_KINDS,
  Part,
  PartialPart,
  type PartKind,
  PartProvenance,
  PartsClaim,
  spanToU,
} from "./house";
import { PackManifest } from "./pack";

const at = { side: "front", u: 1, v: 0.5, w: 1, h: 1.2 };
const valid: Record<PartKind, object> = {
  side: { id: "a.side", side: "front" },
  wall: { id: "a.wall", side: "front", material: "clapboard" },
  window: { id: "a.w1", ...at, type: "double_hung" },
  door: { id: "a.d1", ...at, type: "panel" },
  garage_door: { id: "a.g1", ...at, panels: 4 },
  steps: { id: "a.s1", ...at, rise_m: 1, run: "left" },
  porch: { id: "a.p1", ...at, depth_m: 2 },
  deck: { id: "a.k1", ...at, depth_m: 3, steps: "left" },
  bay: { id: "a.b1", ...at, depth_m: 0.6 },
  overhang: { id: "a.o1", ...at, depth_m: 0.4 },
  roof: { id: "a.r1", side: "front", form: "gable" },
  cross_gable: { id: "a.c1", ...at, depth_m: 1 },
  dormer: { id: "a.dm", ...at, form: "shed" },
  gable: { id: "a.ga", ...at },
  trim: { id: "a.t1", side: "front", element: "frieze" },
  chimney: { id: "a.ch", ...at, in_m: 1.2 },
  solar: { id: "a.so", side: "front", u: 1, w: 2, in_m: 0.5, depth_m: 1.5 },
  vent: { id: "a.v1", ...at },
  light: { id: "a.l1", ...at },
  number_plate: { id: "a.n1", ...at },
  fixture: { id: "a.f1", ...at, type: "meter" },
  finish: { id: "a.fin", side: "front", role: "wall", color: "#aabbcc" },
};
const invalid: Record<PartKind, object> = {
  side: { id: "a.side", side: "up" },
  wall: { id: "a.wall", side: "front" },
  window: { id: "a.w1", ...at, w: -1, type: "double_hung" },
  door: { id: "a.d1", ...at },
  garage_door: { id: "a.g1", ...at, panels: 0 },
  steps: { id: "a.s1", ...at, rise_m: 1, run: "sideways" },
  porch: { id: "a.p1", ...at },
  deck: { id: "a.k1", ...at, depth_m: 3, steps: "back" },
  bay: { id: "a.b1", ...at, depth_m: 0.6, form: "hex" },
  overhang: { id: "a.o1", ...at, depth_m: "deep" },
  roof: { id: "a.r1", side: "front" },
  cross_gable: { id: "a.c1", ...at },
  dormer: { id: "a.dm", ...at },
  gable: { id: "A B", ...at },
  trim: { id: "a.t1", side: "front", element: "cornice" },
  chimney: { id: "a.ch", ...at, in_m: 0 },
  solar: { id: "a.so", side: "front", u: 1, w: 2, in_m: -1, depth_m: 1.5 },
  vent: { id: "a.v1", side: "front" },
  light: { id: "a.l1", ...at, v: Number.NaN },
  number_plate: { id: "a.n1", ...at, h: 0 },
  fixture: { id: "a.f1", ...at, type: "pool" },
  finish: { id: "a.fin", side: "front", role: "sky", color: "#aabbcc" },
};

test("every part kind has a valid and an invalid example", () => {
  expect(Object.keys(valid).sort()).toEqual([...PART_KINDS].sort());
  for (const k of PART_KINDS) {
    expect(Part.safeParse({ kind: k, ...valid[k] }).success, `valid ${k}`).toBe(true);
    expect(Part.safeParse({ kind: k, ...invalid[k] }).success, `invalid ${k}`).toBe(false);
  }
  expect(Part.safeParse({ kind: "spaceship", id: "x", side: "front" }).success).toBe(false);
});

test("a partial part needs only its kind, and refuses unknown fields", () => {
  expect(PartialPart.safeParse({ kind: "window", shutters: true }).success).toBe(true);
  expect(PartialPart.safeParse({ kind: "window", shutterz: true }).success).toBe(false);
  expect(PartialPart.safeParse({ shutters: true }).success).toBe(false);
});

test("mirroring twice returns the part", () => {
  for (const k of PART_KINDS) {
    const p = PartialPart.parse({ kind: k, ...valid[k] });
    expect(mirrorPart(mirrorPart(p, 9.5), 9.5)).toEqual(p);
  }
  const s = PartialPart.parse({ kind: "steps", ...valid.steps, side: "right", u: 2 });
  expect(mirrorPart(s, 8)).toMatchObject({ side: "left", u: 8 - 2 - 1, run: "right" });
  const d = PartialPart.parse({ kind: "door", ...valid.door, sidelights: "left" });
  expect(mirrorPart(d, 8)).toMatchObject({ sidelights: "right", u: 6 });
});

test("on a south-facing pair the home on the left seen from the street gets the smaller u", () => {
  // Today's spans run right to left: [0, 0.5] is the right-hand home.
  const W = 12;
  const rightHome = spanToU([0, 0.5], W);
  const leftHome = spanToU([0.5, 1], W);
  expect(leftHome.u0_m).toBe(0);
  expect(rightHome.u0_m).toBe(6);
  expect(leftHome.u0_m).toBeLessThan(rightHome.u0_m);
  // Seen from behind the order flips.
  expect(spanToU([0.5, 1], W, "back").u0_m).toBe(6);
  expect(spanToU([0, 0.5], W, "back").u0_m).toBe(0);
});

test("a part on a party wall is dropped and listed", () => {
  const r = dropHidden(
    [
      { id: "a", side: "left" as const },
      { id: "b", side: "front" as const },
    ],
    ["front", "right", "back"],
  );
  expect(r.kept.map((p) => p.id)).toEqual(["b"]);
  expect(r.issues).toMatchObject([{ code: "part_on_party_wall", id: "a" }]);
  expect(dropHidden([{ id: "r" }], ["front"]).kept).toHaveLength(1);
});

test("merging patches fills fields, honours null, and drops what fails the full schema", () => {
  const strong = PartialPart.parse({ kind: "window", shutters: true });
  const weak = PartialPart.parse({ kind: "window", ...valid.window, shutters: false });
  const ok = mergePatches([strong, weak]);
  expect(ok.part?.kind === "window" && ok.part.shutters).toBe(true);
  // Another kind, or anything past a null, does not bleed in.
  const porch = PartialPart.parse({ kind: "porch", railing: true });
  const steps = PartialPart.parse({ kind: "steps", ...valid.steps });
  expect(mergePatches([steps, porch]).part?.kind).toBe("steps");
  expect(mergePatches([strong, null, weak]).part).toBeNull();
  expect(mergePatches([null, weak])).toEqual({ part: null, absent: true });
  expect(mergePatches([strong]).part).toBeNull();
});

test("a manifest with entities and a by_entry attribute parses, and old manifests still do", () => {
  const base = { name: "x-pack", version: "1.0.0", kind: "layer", title: "t" };
  const next = PackManifest.parse({
    ...base,
    entities: [{ kind: "house_plan", stable_key: "plan-a", title: "Plan A" }],
    attributes: [{ key: "form.parts", type: "json", label: "Parts", merge: "by_entry" }],
  });
  expect(next.entities).toHaveLength(1);
  expect(next.attributes[0]?.merge).toBe("by_entry");
  const old = PackManifest.parse({
    ...base,
    attributes: [{ key: "roof.form", type: "string", label: "Roof" }],
  });
  expect(old.entities).toEqual([]);
  expect(old.attributes[0]?.merge).toBe("whole");
  expect(
    PackManifest.safeParse({ ...base, attributes: [{ key: "a.b", type: "json", label: "x", merge: "deep" }] })
      .success,
  ).toBe(false);
});

test("provenance allows a null source and an optional placed method", () => {
  expect(PartProvenance.safeParse(["estimated", "low", null, "plan"]).success).toBe(true);
  expect(PartProvenance.safeParse(["seen", "high", "obs", "own", "estimated"]).success).toBe(true);
  expect(PartProvenance.safeParse(["seen", "high", "", "own"]).success).toBe(false);
  expect(PartProvenance.safeParse(["seen", "high", "obs", "elsewhere"]).success).toBe(false);
});

test("a home frame exposes every side by default; a house and a parts claim parse", () => {
  expect(HomeFrame.parse({ u0_m: 0, width_m: 5, first_floor_m: 0.5 }).exposed).toEqual([
    "front",
    "right",
    "back",
    "left",
  ]);
  const part = Part.parse({ kind: "window", ...valid.window });
  const house = {
    v: 1,
    homes: [{ home: "h1", plan: null, mirror: false, fit: null }],
    parts: [{ part, p: ["recorded", "medium", null, "own"] }],
    issues: [],
  };
  expect(House.safeParse(house).success).toBe(true);
  expect(House.safeParse({ ...house, v: 2 }).success).toBe(false);
  expect(
    PartsClaim.safeParse({ "h1/w1": { kind: "window" }, "h1/w2": null, "h1/w3": { agrees: "abc" } }).success,
  ).toBe(true);
  expect(PartsClaim.safeParse({ "h1/w1": { shutters: true } }).success).toBe(false);
});

test("mirroring flips a railing and refuses u without w", () => {
  const s = PartialPart.parse({ kind: "steps", ...valid.steps, railing: "left" });
  expect(mirrorPart(s, 8)).toMatchObject({ railing: "right" });
  expect(() => mirrorPart({ kind: "window", u: 1 } as PartialPart, 8)).toThrow();
});
