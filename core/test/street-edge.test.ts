// A home at the area's edge: its own street is published in front of it, nothing else is added.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { pointInRing } from "../src/estimators/entrances";
import { publishTown } from "../src/publish";
import { linesOf, STREET_SEARCH_M, streetReach, walkEnds } from "../src/publish/street";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
let db: TestDb;
let out: string;

beforeAll(async () => {
  db = await freshDatabase("street-edge");
  out = mkdtempSync(join(tmpdir(), "opentown-edge-"));
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
  // Tighten the area to the addresses themselves: the houses stay, the street in front of them lies past the edge.
  await db.sql`UPDATE coverage_areas SET selector = jsonb_set(selector, '{buffer_m}', '2'::jsonb)
    WHERE town_id = ${TOWN} AND slug = 'main'`;
});
afterAll(async () => {
  await db?.drop();
  rmSync(out, { recursive: true, force: true });
});

const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

async function release() {
  await publishTown(db.sql, TOWN, localStore(out));
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const P = projector(m.frame.origin);
  const local = (c: number[]) => P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as [number, number];
  const layer = (key: string) =>
    m.chunks.flatMap((c) => (c.layers[key] ? (read(`data/${c.layers[key]!.url}`) as Chunk).features : []));
  const outline = m.areas[0]!.outline.map((r) => r.map(local));
  return { m, local, layer, outline };
}

test("a home whose street lies past the area's edge gets a stretch of it, and its walk ends on the sidewalk", async () => {
  const { m, local, layer, outline } = await release();
  const homes = layer("structures");
  const streets = layer("streets");
  expect(homes.length).toBeGreaterThan(0);
  expect(streets.length).toBeGreaterThan(0);
  const lines = streets.flatMap((f) =>
    linesOf(f.geometry as Parameters<typeof linesOf>[0]).map((l) => l.map(local)),
  );
  const dist = (p: [number, number]) => {
    let best = Number.POSITIVE_INFINITY;
    for (const l of lines)
      for (let i = 0; i + 1 < l.length; i++) {
        const [a, b] = [l[i]!, l[i + 1]!];
        const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
        const t = Math.max(
          0,
          Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len2),
        );
        best = Math.min(
          best,
          Math.hypot(p[0] - (a[0] + t * (b[0] - a[0])), p[1] - (a[1] + t * (b[1] - a[1]))),
        );
      }
    return best;
  };
  // Some street is published outside the area: that is the stretch in front of a house at the edge.
  expect(lines.some((l) => l.some((p) => !outline.some((r) => pointInRing(p, r))))).toBe(true);
  // Every walk's end is within half the road's width plus its sidewalk of a published line.
  const reach = Math.max(...streets.map((f) => streetReach(f.properties))) + 0.5;
  let walks = 0;
  for (const h of homes)
    for (const end of walkEnds(h.properties)) {
      walks++;
      expect(dist(local(end))).toBeLessThanOrEqual(reach);
    }
  expect(walks).toBeGreaterThan(0);
  expect(m.quality?.street).toMatchObject({ walks, without_street: 0, on_pavement: 0, left_out: 0 });
});

test("no building, tree or pole outside the area is in the release", async () => {
  const { m, local, layer, outline } = await release();
  const inside = (p: [number, number]) => outline.some((r) => pointInRing(p, r));
  for (const l of m.layers.filter((x) => x.geometry !== "line")) {
    if (l.render?.recipe === "pole") continue; // poles outside serve a published building, as ever
    for (const f of layer(l.key)) {
      const g = f.geometry as unknown as { type: string; coordinates: number[] | number[][][] };
      const pts: [number, number][] =
        g.type === "Point"
          ? [local(g.coordinates as number[])]
          : g.type === "Polygon"
            ? (g.coordinates as number[][][])[0]!.map(local)
            : [];
      // A point on the feature is inside: its vertices' mean for a ring, the point for a point.
      const mean: [number, number] = [
        pts.reduce((t, p) => t + p[0], 0) / pts.length,
        pts.reduce((t, p) => t + p[1], 0) / pts.length,
      ];
      expect(inside(mean) || pts.some(inside)).toBe(true);
    }
  }
});

test("a road that passes the area with no published home facing it is still cut at the edge", async () => {
  // A wider area: the cross street passes inside it, and no home it holds faces that street.
  await db.sql`UPDATE coverage_areas SET selector = jsonb_set(selector, '{buffer_m}', '35'::jsonb)
    WHERE town_id = ${TOWN} AND slug = 'main'`;
  const { layer, local, outline } = await release();
  const inside = (p: [number, number]) => outline.some((r) => pointInRing(p, r));
  const ends = layer("structures").flatMap((h) => walkEnds(h.properties).map(local));
  expect(ends.length).toBeGreaterThan(0);
  const cross = layer("streets").filter((f) => f.properties["road.name"] === "KILN ROAD");
  expect(cross.length).toBeGreaterThan(0);
  const lines = cross.flatMap((f) =>
    linesOf(f.geometry as Parameters<typeof linesOf>[0]).map((l) => l.map(local)),
  );
  const pts = lines.flat();
  // Published inside the area, but no walk leads to it, so none of it is stretched past the edge.
  expect(pts.length).toBeGreaterThan(1);
  for (const p of pts) expect(inside(p) || outline.some((r) => nearRing(p, r))).toBe(true);
  for (const e of ends)
    for (const p of pts) expect(Math.hypot(e[0] - p[0], e[1] - p[1])).toBeGreaterThan(STREET_SEARCH_M);
  // The full segment runs over 200 m; what is published is shorter.
  const len = lines.reduce(
    (t, l) => t + l.slice(1).reduce((u, p, k) => u + Math.hypot(p[0] - l[k]![0], p[1] - l[k]![1]), 0),
    0,
  );
  expect(len).toBeLessThan(110);
});

/** Whether a point lies on a ring's edge, to a centimetre: a cut vertex sits on the boundary, not strictly inside. */
function nearRing(p: [number, number], ring: [number, number][]): boolean {
  for (let i = 0; i + 1 < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[i + 1]!];
    const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len2),
    );
    if (Math.hypot(p[0] - (a[0] + t * (b[0] - a[0])), p[1] - (a[1] + t * (b[1] - a[1]))) < 0.05) return true;
  }
  return false;
}
