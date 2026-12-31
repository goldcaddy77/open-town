// What a pack can say about one thing: read, applied to a feature, and what hangs from a thing that is gone.
// Pure: no database. The same claims through a real release are in things-db.test.ts.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector, type RenderSpec } from "@opentown/contracts";
import {
  addedDefaults,
  applyThing,
  drawnLayersOf,
  dropWiresToGone,
  followMovedPoles,
  goneIds,
  insideRings,
  lastThingClaims,
  layerForAdded,
  layerForAddedOrOwn,
  moveGeometry,
  readThingClaims,
  thingRow,
  wireEndOf,
} from "../src/publish/corrections";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2);
const local = (c: number[]) => P.toLocal(c[0]!, c[1]!, 0).slice(0, 2);
const read = (o: Record<string, unknown>) =>
  readThingClaims(
    Object.entries(o).map(([key, value]) => ({ key, value })),
    "trees T1",
  );
const TREE: RenderSpec = { recipe: "tree" };
const POLE: RenderSpec = { recipe: "pole", model: "kit:pole" };
const FENCE: RenderSpec = { recipe: "barrier" };
const point = (e: number, n: number) => ({ type: "Point", coordinates: at(e, n) });
const props = () => ({ _id: "a", _kind: "tree", _p: {} }) as ChunkFeature["properties"];

test("every claim is read, and each one that cannot be read names its key", () => {
  const ok = read({
    "thing.present": false,
    "thing.offset_m": [2, -3],
    "thing.bearing_deg": -90,
    "thing.height_m": 4,
    "thing.width_m": 2,
    "thing.kind": "oval",
    "thing.species": "elm",
    "thing.color": "#aabbcc",
    "thing.material": "wood",
    "thing.added": { kind: "tree", at: [174.78, -41.29] },
  });
  expect(ok.problems).toEqual([]);
  expect(ok.claims).toMatchObject({
    present: false,
    offset: [2, -3],
    bearing_deg: 270,
    look: { height_m: 4, width_m: 2, kind: "oval", species: "elm", color: "#aabbcc", material: "wood" },
    added: { kind: "tree", at: [174.78, -41.29] },
  });
  expect(read({ "thing.offset_m": { east: 1, north: 2 } }).claims.offset).toEqual([1, 2]);
  const bad = read({
    "thing.present": "no",
    "thing.offset_m": [1],
    "thing.height_m": 0,
    "thing.kind": "",
    "thing.added": { kind: "castle", at: [0, 0] },
    "thing.nonsense": 1,
  });
  expect(bad.problems.map((p) => p.split(" ")[0]).sort()).toEqual([
    "thing.added",
    "thing.height_m",
    "thing.kind",
    "thing.nonsense",
    "thing.offset_m",
    "thing.present",
  ]);
  expect(bad.claims).toEqual({ look: {} });
  // A fence needs a line, anything else a place.
  expect(read({ "thing.added": { kind: "fence", at: [1, 2] } }).problems).toHaveLength(1);
  expect(read({ "thing.added": { kind: "hydrant", line: [] } }).problems).toHaveLength(1);
});

test("a tree is moved by metres east and north and keeps the new place, a pole is turned, a fence run is turned", () => {
  const tree = applyThing({
    geometry: point(10, 20),
    props: props(),
    spec: TREE,
    claims: read({ "thing.offset_m": [3, -4] }).claims,
    P,
    ref: "t",
  });
  const [e, n] = local((tree.geometry as { coordinates: number[] }).coordinates);
  expect(e).toBeCloseTo(13, 1);
  expect(n).toBeCloseTo(16, 1);

  const pp = props();
  applyThing({
    geometry: point(0, 0),
    props: pp,
    spec: POLE,
    claims: read({ "thing.bearing_deg": 90 }).claims,
    P,
    ref: "p",
  });
  expect(pp["pole.heading_deg"]).toBe(90);

  const line = { type: "LineString", coordinates: [at(0, 0), at(0, 10)] };
  const turned = applyThing({
    geometry: line,
    props: props(),
    spec: FENCE,
    claims: read({ "thing.bearing_deg": 90 }).claims,
    P,
    ref: "f",
  });
  const [a, b] = (turned.geometry as { coordinates: number[][] }).coordinates.map(local);
  // Due north before, due east after, turned about the middle of the run.
  expect(b![0]! - a![0]!).toBeCloseTo(10, 2);
  expect(b![1]! - a![1]!).toBeCloseTo(0, 2);
  expect((a![0]! + b![0]!) / 2).toBeCloseTo(0, 2);
  expect((a![1]! + b![1]!) / 2).toBeCloseTo(5, 2);
});

test("size, kind, species, colour and material take the place of what the town had, where the recipe draws them", () => {
  const t = props();
  Object.assign(t, { "tree.height_m": 6, "tree.species": "oak" });
  const lead = ["seen", "high", null, "2026-12-30"];
  const r = applyThing({
    geometry: point(0, 0),
    props: t,
    spec: TREE,
    claims: read({ "thing.height_m": 9, "thing.width_m": 5, "thing.species": "elm", "thing.kind": "oval" })
      .claims,
    P,
    ref: "t",
    lead: () => lead,
  });
  expect(r.problems).toEqual([]);
  expect(t).toMatchObject({
    "tree.height_m": 9,
    "tree.crown_spread_m": 5,
    "tree.species": "elm",
    "tree.habit": "oval",
  });
  expect(t._p["tree.height_m"]).toEqual(lead as never);

  const f = props();
  applyThing({
    geometry: { type: "LineString", coordinates: [at(0, 0), at(5, 0)] },
    props: f,
    spec: FENCE,
    claims: read({ "thing.kind": "stone_wall", "thing.height_m": 1.2, "thing.color": "#112233" }).claims,
    P,
    ref: "f",
  });
  expect(f).toMatchObject({
    "barrier.kind": "stone_wall",
    "barrier.height_m": 1.2,
    "barrier.finish": "#112233",
  });
});

test("a value the recipe cannot draw is a problem naming the key, and changes nothing", () => {
  const t = props();
  const r = applyThing({
    geometry: point(0, 0),
    props: t,
    spec: TREE,
    claims: read({
      "thing.color": "red",
      "thing.material": "wood",
      "thing.kind": "tower",
      "thing.bearing_deg": 10,
    }).claims,
    P,
    ref: "trees T1",
  });
  expect(r.problems.map((p) => p.split(" ")[0]).sort()).toEqual([
    "thing.bearing_deg",
    "thing.color",
    "thing.kind",
    "thing.material",
  ]);
  expect(r.problems.every((p) => p.includes("trees T1"))).toBe(true);
  expect(Object.keys(t).sort()).toEqual(["_id", "_kind", "_p"]);

  const f = props();
  const fence = applyThing({
    geometry: { type: "LineString", coordinates: [at(0, 0), at(5, 0)] },
    props: f,
    spec: FENCE,
    claims: read({
      "thing.kind": "moat",
      "thing.color": "teal-ish",
      "thing.width_m": 2,
      "thing.species": "oak",
    }).claims,
    P,
    ref: "f",
  });
  expect(fence.problems.map((p) => p.split(" ")[0]).sort()).toEqual([
    "thing.color",
    "thing.kind",
    "thing.species",
    "thing.width_m",
  ]);
});

test("a wire to a pole that is gone is taken out and the pole's other wires stay", () => {
  const span = { to: [0, 0], from_h_m: 8, to_h_m: 8, sag_m: 0.2, n: 1 };
  const pole = (spans: Record<string, unknown>): ChunkFeature =>
    ({
      type: "Feature",
      geometry: point(0, 0),
      properties: {
        _id: "x",
        _kind: "pole",
        _p: { "wire.spans": ["recorded", "high", null] },
        "wire.spans": spans,
      },
    }) as unknown as ChunkFeature;
  const a = pole({ "pole:P2:primary": span, "pole:P3:primary": span, "building:H1:service_drop": span });
  const b = pole({ "pole:P2:neutral": span });
  const n = dropWiresToGone([a, b], new Set([wireEndOf("pole", "P2")]), "pole");
  expect(n).toBe(2);
  expect(Object.keys(a.properties["wire.spans"] as object).sort()).toEqual([
    "building:H1:service_drop",
    "pole:P3:primary",
  ]);
  // A pole left with no wire says nothing of wires.
  expect(b.properties["wire.spans"]).toBeUndefined();
  expect(b.properties._p["wire.spans"]).toBeUndefined();
  // Nothing gone, nothing touched.
  expect(dropWiresToGone([a], new Set(), "pole")).toBe(0);
});

test("a thing is gone when its claim says so, and so is the survivor of records joined to it; true undoes it", () => {
  const values = new Map([
    ["dup", new Map<string, unknown>([["thing.present", false]])],
    ["solo", new Map<string, unknown>([["thing.present", false]])],
    ["back", new Map<string, unknown>([["thing.present", true]])],
  ]);
  const gone = goneIds(values, new Map([["dup", "survivor"]]));
  expect([...gone].sort()).toEqual(["dup", "solo", "survivor"]);
  expect(goneIds(new Map(), new Map([["a", "b"]])).size).toBe(0);
});

test("of two claims of one pack on one key the last wins, and only a thing claim is collapsed", () => {
  const c = (key: string, value: unknown, stable_key = "T1") => ({
    entity: { kind: "tree", stable_key },
    key,
    value,
  });
  const kept = lastThingClaims([
    c("thing.present", false),
    c("tree.height_m", 3),
    c("thing.present", true),
    c("tree.height_m", 4),
    c("thing.present", false, "T2"),
    c("thing.present", false),
  ]);
  // The last word on T1 is false (said again after true); T2 has its own; a tree key is never collapsed.
  expect(kept.map((x) => `${x.entity.stable_key} ${x.key} ${x.value}`)).toEqual([
    "T1 tree.height_m 3",
    "T1 tree.height_m 4",
    "T2 thing.present false",
    "T1 thing.present false",
  ]);
});

test("a layer draws an added kind by its recipe and kit, and a bush is a small round crown", () => {
  const layers = [
    { key: "trees", render: TREE },
    { key: "poles", render: POLE },
    { key: "fences", render: FENCE },
    { key: "hydrants", render: { recipe: "prop", model: "kit:hydrant" } as RenderSpec },
  ];
  expect(layerForAdded("tree", layers)?.key).toBe("trees");
  expect(layerForAdded("bush", layers)?.key).toBe("trees");
  expect(layerForAdded("fence", layers)?.key).toBe("fences");
  expect(layerForAdded("hydrant", layers)?.key).toBe("hydrants");
  expect(layerForAdded("mailbox", layers)).toBeNull();
  // A kind the engine draws with a kit of its own is drawn in a layer made for it; a tree needs the town's own.
  expect(layerForAddedOrOwn("mailbox", layers)).toMatchObject({
    key: "added-mailbox",
    render: { recipe: "prop", model: "kit:mailbox" },
  });
  expect(layerForAddedOrOwn("sign", [])).toMatchObject({ render: { model: "kit:street-sign" } });
  expect(layerForAddedOrOwn("fence", [])).toMatchObject({
    geometry_type: "line",
    render: { recipe: "barrier" },
  });
  expect(layerForAddedOrOwn("hydrant", layers)?.key).toBe("hydrants");
  expect(layerForAddedOrOwn("tree", [])).toBeNull();
  expect(addedDefaults("bush")).toMatchObject({ "tree.habit": "ornamental", "tree.height_m": 1.2 });
  expect(addedDefaults("tree")).toEqual({});
});

test("of two packs drawing one kind only the stronger pack's layer is drawn", () => {
  const l = (key: string, v: string) => ({
    key,
    entity_kind: "tree",
    geometry_type: "point",
    render: TREE,
    pack_version_id: v,
  });
  expect(drawnLayersOf([l("weak", "v2"), l("strong", "v1")], ["v1", "v2"]).map((x) => x.key)).toEqual([
    "strong",
  ]);
});

test("the list says where a thing stands now, what it draws, and that it is gone", () => {
  const row = thingRow({
    id: "id1",
    stableKey: "T1",
    layerKind: "tree",
    spec: TREE,
    at: at(10, 20) as [number, number],
    values: new Map<string, unknown>([
      ["tree.height_m", 6.123],
      ["tree.crown_spread_m", 4],
      ["tree.species", "oak"],
    ]),
    claims: read({ "thing.offset_m": [1, 1], "thing.species": "elm", "thing.present": false }).claims,
    gone: true,
    P,
  });
  expect(row).toEqual({
    id: "id1",
    stable_key: "T1",
    kind: "tree",
    x: 11,
    y: 21,
    height_m: 6.12,
    spread_m: 4,
    species: "elm",
    present: false,
  });
});

test("a point is inside a ring, and outside it", () => {
  const ring = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  expect(insideRings([5, 5], [ring])).toBe(true);
  expect(insideRings([15, 5], [ring])).toBe(false);
});

test("a geometry collection is moved part by part", () => {
  const g = moveGeometry(
    {
      type: "GeometryCollection",
      geometries: [point(0, 0), { type: "LineString", coordinates: [at(0, 0), at(1, 0)] }],
    },
    [2, 0],
    P,
  ) as unknown as { geometries: { coordinates: number[] & number[][] }[] };
  expect(local(g.geometries[0]!.coordinates)[0]).toBeCloseTo(2, 1);
  expect(local(g.geometries[1]!.coordinates[1]!)[0]).toBeCloseTo(3, 1);
});

test("a prop, a pole and a driveway report what they cannot draw, and the list shows only what is drawn", () => {
  const HYDRANT: RenderSpec = { recipe: "prop", model: "kit:hydrant" };
  const DRIVEWAY: RenderSpec = { recipe: "surface" };
  const run = (spec: RenderSpec, claims: Record<string, unknown>) => {
    const p = props();
    const r = applyThing({ geometry: point(0, 0), props: p, spec, claims: read(claims).claims, P, ref: "x" });
    return { p, problems: r.problems.map((m) => m.split(" ")[0]).sort() };
  };
  // A prop is drawn from its kit: only its height and its heading come from the record.
  expect(
    run(HYDRANT, { "thing.material": "steel", "thing.kind": "stop", "thing.height_m": 1 }),
  ).toMatchObject({
    problems: ["thing.kind", "thing.material"],
    p: { "pole.height_m": 1 },
  });
  // A pole is drawn in wood, steel or concrete only.
  expect(run(POLE, { "thing.material": "plastic" }).problems).toEqual(["thing.material"]);
  expect(run(POLE, { "thing.material": "Steel" })).toMatchObject({
    problems: [],
    p: { "pole.material": "Steel" },
  });
  // A driveway is flat or cut.
  expect(run(DRIVEWAY, { "thing.kind": "flat" })).toMatchObject({
    problems: [],
    p: { "driveway.kind": "flat" },
  });
  expect(run(DRIVEWAY, { "thing.kind": "gravel" }).problems).toEqual(["thing.kind"]);
  // The list does not show a value the town did not draw.
  const row = thingRow({
    id: "i",
    stableKey: "T1",
    layerKind: "tree",
    spec: TREE,
    at: at(0, 0) as [number, number],
    values: new Map(),
    claims: read({ "thing.color": "red", "thing.kind": "tower" }).claims,
    gone: false,
    P,
  });
  expect(row).toEqual({ id: "i", stable_key: "T1", kind: "tree", x: 0, y: 0, present: true });
  // A fence's finish is one value: a hex colour is its colour, a word its material, never both.
  const fence = (c: Record<string, unknown>) =>
    thingRow({
      id: "f",
      stableKey: "F1",
      layerKind: "fence",
      spec: FENCE,
      at: at(0, 0) as [number, number],
      values: new Map(),
      claims: read(c).claims,
      gone: false,
      P,
    });
  expect(fence({ "thing.color": "#112233" })).toMatchObject({ color: "#112233" });
  expect(fence({ "thing.color": "#112233" })).not.toHaveProperty("material");
  expect(fence({ "thing.material": "stained" })).toMatchObject({ material: "stained" });
  expect(fence({ "thing.material": "stained" })).not.toHaveProperty("color");
  // An added bush keeps the kind the claim named, not the recipe's.
  expect(
    thingRow({
      id: "b",
      stableKey: "new-bush",
      layerKind: "bush",
      spec: TREE,
      at: at(0, 0) as [number, number],
      values: new Map(Object.entries(addedDefaults("bush"))),
      claims: { look: {} },
      gone: false,
      P,
    }).kind,
  ).toBe("bush");
});

test("a wire follows a pole that was moved, and its sag grows with its length", () => {
  const span = (to: number[]) => ({ to, from_h_m: 8, to_h_m: 8, sag_m: 0.5, n: 1 });
  const pole = (id: string, e: number, spans: Record<string, unknown>) =>
    ({
      type: "Feature",
      geometry: point(e, 0),
      properties: { _id: id, "wire.spans": spans },
    }) as unknown as ChunkFeature;
  const p1 = pole("p1", 0, { "pole:K2:primary": span(at(20, 0)) });
  // P2 moved 20 m east: the wire from P1 ends where P2 now stands, and is twice as long.
  expect(followMovedPoles([p1], new Map(), new Map([["pole:K2", [20, 0]]]), P)).toBe(1);
  const s = (p1.properties["wire.spans"] as Record<string, { to: number[]; sag_m: number }>)[
    "pole:K2:primary"
  ]!;
  expect(local(s.to)[0]).toBeCloseTo(40, 1);
  expect(s.sag_m).toBeCloseTo(1, 2);
  // The moved pole's own wires follow it: P3 moved 10 m north, towards its wire's far end.
  const p3 = pole("p3", 0, { "pole:K9:primary": span(at(0, 20)) });
  followMovedPoles([p3], new Map([["p3", [0, 10]]]), new Map(), P);
  const t = (p3.properties["wire.spans"] as Record<string, { to: number[]; sag_m: number }>)[
    "pole:K9:primary"
  ]!;
  expect(local(t.to)[1]).toBeCloseTo(20, 1);
  expect(t.sag_m).toBeCloseTo(0.5 * (20 / 30), 2);
  // Nothing moved: nothing changes.
  expect(
    followMovedPoles([pole("p4", 0, { "pole:K2:primary": span(at(5, 0)) })], new Map(), new Map(), P),
  ).toBe(0);
});
