// Roads past the town line: the pieces that make them (joining at the line, thinning, the land box, the role a layer
// has, the count line) and what the pyramid does with them. No database: the publish itself is in past-line-db.test.ts.
import { expect, test } from "bun:test";
import { decodeBinary } from "@opentown/contracts";
import { addsUp, type KindCount, type SourceEntity } from "../src/publish/count-check";
import {
  compilePyramid,
  JOIN_TOL_M,
  joinAtEnds,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
  simplifyLine,
} from "../src/publish/lod";
import { landCellsOf, pastLineRole, reconcilePastLine, trimNearOverlap } from "../src/publish/past-line";

type Line = [number, number][];
const L = (...p: [number, number][]): Line => p;

test("a stretch past the town line is joined to the road's own cut where their ends meet, in either direction, with no doubled point", () => {
  const near = [L([0, 0], [200, 0])];
  // Starts at the cut (3 cm off: a rounding of the database's two cuts) and runs on.
  expect(joinAtEnds(near, [L([200.03, 0], [300, 5])])).toEqual([L([0, 0], [200, 0], [300, 5])]);
  // Digitized the other way: the same road.
  expect(joinAtEnds(near, [L([300, 5], [200.03, 0])])).toEqual([L([0, 0], [200, 0], [300, 5])]);
  // A road that starts at the line and runs out on both sides of a near part.
  expect(joinAtEnds([L([100, 0], [200, 0])], [L([0, 0], [100, 0.04])])).toEqual([
    L([0, 0], [100, 0], [200, 0]),
  ]);
});

test("stretches that meet nothing stay apart, two near lines are never joined to each other, and a far chain joins in one", () => {
  const near = [L([0, 0], [100, 0]), L([100, 0], [200, 0])];
  expect(joinAtEnds(near, [])).toEqual(near);
  expect(joinAtEnds([L([0, 0], [200, 0])], [L([205, 0], [300, 0])])).toEqual([
    L([0, 0], [200, 0]),
    L([205, 0], [300, 0]),
  ]);
  // The tolerance is 5 cm.
  expect(JOIN_TOL_M).toBe(0.05);
  expect(joinAtEnds([L([0, 0], [200, 0])], [L([200.06, 0], [300, 0])])).toHaveLength(2);
  // Two far stretches that meet each other and the near cut are one line.
  expect(joinAtEnds([L([0, 0], [200, 0])], [L([250, 0], [300, 0]), L([200, 0], [250, 0])])).toEqual([
    L([0, 0], [200, 0], [250, 0], [300, 0]),
  ]);
});

test("thinning a line keeps its ends and every bend past the tolerance, and drops points on a straight run", () => {
  const straight = Array.from({ length: 50 }, (_, i): [number, number] => [i * 10, 0.2 * Math.sin(i)]);
  expect(simplifyLine(straight, 1)).toEqual([straight[0]!, straight[49]!]);
  const bent = L([0, 0], [100, 0], [200, 0], [200, 100]);
  expect(simplifyLine(bent, 1)).toEqual(L([0, 0], [200, 0], [200, 100]));
  expect(simplifyLine(L([1, 1], [2, 2]), 1)).toEqual(L([1, 1], [2, 2]));
});

const manifests = new Map<string, { layers: { key: string; clip_to_town: boolean }[] }>([
  [
    "v1",
    {
      layers: [
        { key: "streets", clip_to_town: false },
        { key: "far_streets", clip_to_town: false },
        { key: "clipped", clip_to_town: true },
      ],
    },
  ],
]);
const layer = (key: string, render: object | null, geometry_type = "line") => ({
  key,
  pack_version_id: "v1",
  geometry_type,
  render: render as never,
});

test("a layer belongs past the line only when it says clip_to_town false and draws roads; one that is not walkable is drawn only there", () => {
  expect(pastLineRole(layer("streets", { recipe: "ribbon", walkable: true }), manifests)).toBe("town");
  expect(pastLineRole(layer("far_streets", { recipe: "ribbon" }), manifests)).toBe("only");
  expect(pastLineRole(layer("clipped", { recipe: "ribbon", walkable: true }), manifests)).toBeNull();
  expect(pastLineRole(layer("far_streets", { recipe: "barrier" }), manifests)).toBeNull();
  expect(pastLineRole(layer("far_streets", { recipe: "ribbon" }, "polygon"), manifests)).toBeNull();
  expect(pastLineRole(layer("unknown", { recipe: "ribbon" }), manifests)).toBeNull();
  expect(
    pastLineRole({ ...layer("streets", { recipe: "ribbon" }), pack_version_id: "other" }, manifests),
  ).toBeNull();
});

test("the land is the superchunks that hold a chunk, not the box round them, so a hole in the town is not land", () => {
  // 200 m cells, 800 m superchunks: cells 0_0, 4_0 and 0_4 are in superchunks (0,0), (1,0) and (0,1), and (1,1) is a hole.
  expect(landCellsOf(["0_0", "4_0@later", "0_4", "1_1"], 200)).toEqual([
    [0, 0],
    [0, 800],
    [800, 0],
  ]);
  // A cell west and south of the origin is in the superchunk there.
  expect(landCellsOf(["-1_-1"], 200)).toEqual([[-800, -800]]);
  expect(landCellsOf([], 200)).toEqual([]);
});

test("a far stretch that starts on its road's own cut starts again where the cut ends, so nothing is drawn twice", () => {
  // The cut runs 20 m past the line (a home's street stretch); the stretch starts at the line.
  expect(trimNearOverlap([L([0, 0], [320, 0])], [L([300, 0], [790, 0])], 0.05)).toEqual([
    L([320, 0], [790, 0]),
  ]);
  // Digitized the other way round: the same.
  expect(trimNearOverlap([L([0, 0], [320, 0])], [L([790, 0], [300, 0])], 0.05)).toEqual([
    L([790, 0], [320, 0]),
  ]);
  // A bend in the overlap is dropped with it.
  expect(trimNearOverlap([L([0, 0], [320, 0])], [L([300, 0], [310, 0], [790, 0])], 0.05)).toEqual([
    L([320, 0], [790, 0]),
  ]);
  // A stretch that starts where the cut ends, or meets nothing, stays as it is.
  expect(trimNearOverlap([L([0, 0], [300, 0])], [L([300, 0], [790, 0])], 0.05)).toEqual([
    L([300, 0], [790, 0]),
  ]);
  expect(trimNearOverlap([L([0, 0], [300, 0])], [L([400, 50], [790, 50])], 0.05)).toEqual([
    L([400, 50], [790, 50]),
  ]);
  expect(trimNearOverlap([], [L([400, 50], [790, 50])], 0.05)).toEqual([L([400, 50], [790, 50])]);
  // A stretch the cut covers wholly is not drawn.
  expect(trimNearOverlap([L([0, 0], [800, 0])], [L([300, 0], [790, 0])], 0.05)).toEqual([]);
  // A road that leaves the town and comes back: the ground between two near cuts is kept, straight or bent.
  const cuts = [L([0, 100], [300, 100]), L([500, 100], [790, 100])];
  expect(trimNearOverlap(cuts, [L([300, 100], [500, 100])], 0.05)).toEqual([L([300, 100], [500, 100])]);
  expect(trimNearOverlap(cuts, [L([300, 100], [400, 160], [500, 100])], 0.05)).toEqual([
    L([300, 100], [400, 160], [500, 100]),
  ]);
  // An overlap at each end is taken off at both ends.
  expect(
    trimNearOverlap(
      [L([0, 100], [320, 100]), L([480, 100], [790, 100])],
      [L([300, 100], [400, 160], [500, 100])],
      0.05,
    ),
  ).toEqual([L([300, 100], [400, 160], [500, 100])]);
  expect(
    trimNearOverlap(
      [L([0, 100], [320, 100]), L([480, 100], [790, 100])],
      [L([300, 100], [400, 100], [500, 100])],
      0.05,
    ),
  ).toEqual([L([320, 100], [400, 100], [480, 100])]);
  // A curved overlap, trimmed and then thinned as the publish does: the near cut keeps its corners, and the overlap still goes.
  const bent = [L([0, 0], [100, 0], [110, 0.5], [120, 0], [125, 10])];
  const curved = L([100, 0], [110, 0.5], [120, 0], [140, 40], [300, 40]);
  expect(trimNearOverlap(bent, [curved], 0.05).map((l) => simplifyLine(l, 1))).toEqual([
    L([125, 10], [140, 40], [300, 40]),
  ]);
  // Two near lines that touch cover one overlap: it is taken off past both.
  expect(
    trimNearOverlap([L([0, 0], [310, 0]), L([310, 0], [330, 0])], [L([300, 0], [790, 0])], 0.05),
  ).toEqual([L([330, 0], [790, 0])]);
  // A near end on the stretch's next corner leaves no repeated point.
  expect(trimNearOverlap([L([0, 0], [120, 0])], [L([100, 0], [120, 0.01], [300, 40])], 0.05)).toEqual([
    L([120, 0.01], [300, 40]),
  ]);
  // After the trim the two join with no doubled ground.
  const far = trimNearOverlap([L([0, 0], [320, 0])], [L([300, 0], [790, 0])], 0.05);
  expect(joinAtEnds([L([0, 0], [320, 0])], far)).toEqual([L([0, 0], [320, 0], [790, 0])]);
});

const entity = (id: string, over: Partial<SourceEntity> = {}): SourceEntity => ({
  id,
  hidden: false,
  suppressed: false,
  leftOut: false,
  forbidden: false,
  gone: false,
  inside: false,
  ...over,
});

test("the count line of far roads names how many came in, were published, and why each of the others was left out, and adds up", () => {
  const source = [
    entity("a"),
    entity("b"),
    entity("hidden", { hidden: true }),
    entity("joined", { suppressed: true }),
    entity("secret", { forbidden: true }),
    entity("gone", { gone: true }),
    entity("whole", { inside: true }),
    entity("beyond"),
  ];
  const c: KindCount = reconcilePastLine("roads", source, new Set(["a", "b"]));
  expect(c.layer).toBe("roads past the town line");
  expect(c).toMatchObject({ source: 8, published: 2 });
  expect(c.gaps).toEqual({
    hidden: 1,
    duplicate: 1,
    in_road: 0,
    not_redistributable: 1,
    gone: 1,
    past_edge: 1,
    in_town: 1,
    unexplained: 0,
  });
  expect(addsUp(c)).toBe(true);
  expect(addsUp(reconcilePastLine("roads", [], new Set()))).toBe(true);
});

const idsOf = (fs: PyramidFeature[]) => numericIds(fs.map((f) => f.id));
const dec = (b: PyramidBlob) => decodeBinary(b.bytes);
const of = (blobs: PyramidBlob[], role: PyramidBlob["role"]) => blobs.filter((b) => b.role === role);

/** A road that crosses the town line at 200 m east and runs on to 700 m, and one that lies wholly past it. */
function scene(withFar: boolean): { blobs: PyramidBlob[]; id: (k: string) => number } {
  const far = withFar ? [L([200.02, 0], [320, 3], [500, 12], [700, 14])] : undefined;
  const features: PyramidFeature[] = [
    {
      id: "highway",
      cls: "road",
      facade: { uv_cm: 1000 },
      states: [{ born_seq: 0, parts: [L([0, 0], [200, 0])], z: 20, ...(far ? { far } : {}) }],
    },
    ...(withFar
      ? [
          {
            id: "far-only",
            cls: "road" as const,
            facade: { uv_cm: 700 },
            states: [{ born_seq: 0, parts: [], far: [L([260, 90], [720, 90])], z: 20 }],
          },
        ]
      : []),
  ];
  const ids = idsOf(features);
  return {
    blobs: compilePyramid({ features, groundAt: (e) => 20 + e * 0.002, ids, epochStarts: [] }),
    id: (k) => ids.get(k)!,
  };
}

test("a road over the town line is one line in the rough and middle levels, whole with no gap over 10 cm, drawn once, and absent from the street level past the line", () => {
  const { blobs, id } = scene(true);
  const hwy = id("highway");
  // The overview is one file; below it the road's own square and the far file of its superchunk together are the road.
  const levels = { lod2: ["lod2"], "lod1 and far": ["lod1", "far"] } as const;
  for (const roles of Object.values(levels)) {
    const parts = roles
      .flatMap((r) => of(blobs, r))
      .flatMap((b) => dec(b).features.filter((f) => f.entity_id === hwy))
      .map((f) => f.points_cm)
      .sort((a, b) => a[0]![0] - b[0]![0]);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts[0]![0]![0]).toBe(0);
    expect(parts[parts.length - 1]!.at(-1)![0]).toBeGreaterThanOrEqual(69_900);
    // Each part starts where the one before ends: the road is whole, and no stretch is drawn twice.
    for (let i = 1; i < parts.length; i++) {
      const [end, start] = [parts[i - 1]!.at(-1)!, parts[i]![0]!];
      expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThanOrEqual(10);
      expect(start[0]).toBeGreaterThanOrEqual(end[0]);
    }
  }
  // The middle level never holds the far stretch itself: a square that refines to street detail would lose it.
  const middle = of(blobs, "lod1").flatMap((b) => dec(b).features.filter((f) => f.entity_id === hwy));
  expect(Math.max(...middle.flatMap((f) => f.points_cm.map(([x]) => x)))).toBeLessThanOrEqual(20_000);
  // The street level holds the road's own cut only: nothing of it, or of the far-only road, lies past the line.
  const street = of(blobs, "lod0").flatMap((b) => dec(b).features);
  expect(street.some((f) => f.entity_id === id("far-only"))).toBe(false);
  for (const f of street.filter((x) => x.entity_id === hwy))
    expect(Math.max(...f.points_cm.map(([x]) => x))).toBeLessThanOrEqual(20_000);
});

test("a road that leaves the town and comes back is drawn whole from end to end in the rough and middle levels, with no gap over 10 cm", () => {
  const cuts = [L([0, 100], [200, 100]), L([500, 100], [700, 100])];
  // The far stretch between the two near cuts is bent; its ends are the cuts' ends.
  const far = trimNearOverlap(cuts, [L([200, 100], [350, 160], [500, 100])], 0.05);
  expect(far).toHaveLength(1);
  const features: PyramidFeature[] = [
    { id: "loop", cls: "road", facade: { uv_cm: 1000 }, states: [{ born_seq: 0, parts: cuts, z: 20, far }] },
  ];
  const ids = idsOf(features);
  const blobs = compilePyramid({ features, groundAt: (e) => 20 + e * 0.002, ids, epochStarts: [] });
  for (const roles of [["lod2"], ["lod1", "far"]] as const) {
    const parts = roles
      .flatMap((r) => of(blobs, r))
      .flatMap((b) => dec(b).features.filter((f) => f.entity_id === ids.get("loop")))
      .map((f) => f.points_cm)
      .sort((a, b) => a[0]![0] - b[0]![0]);
    expect(parts[0]![0]![0]).toBe(0);
    expect(parts.at(-1)!.at(-1)![0]).toBe(70_000);
    for (let i = 1; i < parts.length; i++) {
      const [end, start] = [parts[i - 1]!.at(-1)!, parts[i]![0]!];
      expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThanOrEqual(10);
    }
  }
});

test("a road wholly past the line is in the rough and middle levels as a road strip and is never a street-level feature, so nothing can attach to it", () => {
  const { blobs, id } = scene(true);
  const only = id("far-only");
  expect(of(blobs, "lod0").some((b) => b.entities.includes("far-only"))).toBe(false);
  expect(of(blobs, "lod1").some((b) => b.entities.includes("far-only"))).toBe(false);
  for (const role of ["far", "lod2"] as const) {
    const found = of(blobs, role).flatMap((b) => dec(b).features.filter((f) => f.entity_id === only));
    expect(found.length).toBeGreaterThan(0);
    // A road line (FLAG_ROAD) of its own width: a plain strip, with no inspect card in any file.
    expect(found.every((f) => (f.facade.flags & 0x01) !== 0 && f.facade.uv_cm === 700)).toBe(true);
  }
  expect(of(blobs, "inspect").some((b) => b.entities.includes("far-only"))).toBe(false);
});

test("a road with no stretch past the line compiles exactly as it did", () => {
  const plain = scene(false).blobs;
  const none = compilePyramid({
    features: [
      {
        id: "highway",
        cls: "road",
        facade: { uv_cm: 1000 },
        states: [{ born_seq: 0, parts: [L([0, 0], [200, 0])], z: 20, far: [] }],
      },
    ],
    groundAt: (e) => 20 + e * 0.002,
    ids: numericIds(["highway"]),
    epochStarts: [],
  });
  expect(none.map((b) => Buffer.from(b.bytes).toString("hex"))).toEqual(
    plain.map((b) => Buffer.from(b.bytes).toString("hex")),
  );
});
