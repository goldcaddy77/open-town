// Roads past the town line, published for a whole invented town: a road that crosses the line is whole and drawn once
// in the rough and middle levels, a road wholly past it is there too, and neither is ever in a street-level chunk where a
// walk, a wire or a home's street could attach. Needs a database (OPENTOWN_TEST_DATABASE_URL); the pull request's check
// and the review's database run it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBinary, PyramidManifest, projector, ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { CROSSING, EAST_LINE, WEAVE, writePastLinePack } from "../../tests/support/past-line-pack";
import { publishTown } from "../src/publish";
import { addsUp } from "../src/publish/count-check";
import { numericIds } from "../src/publish/lod";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let out: string;
let work: string;

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("past-line");
  out = mkdtempSync(join(tmpdir(), "opentown-past-line-"));
  work = mkdtempSync(join(tmpdir(), "opentown-past-line-pack-"));
  const pack = join(work, "zz-past");
  writePastLinePack(pack, true);
  await syncPacks(db.sql, [...PACKS, pack]);
  await resolveTown(db.sql, TOWN);
}, 240_000);
afterAll(async () => {
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
});

test.skipIf(!hasDb)(
  "a road over the town line is whole and drawn once, a road wholly past it is drawn, and neither is in any street-level chunk",
  async () => {
    const [main] =
      await db.sql`SELECT pack_version_id FROM coverage_areas WHERE town_id = ${TOWN} AND slug = 'main'`;
    const selector = { layer: "addresses", where: {}, buffer_m: 0, edge: "town_line", read_cards: false };
    const camera = { position: { e: 0, n: 0, u: 1.6 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
    await db.sql`INSERT INTO coverage_areas (town_id, slug, title, selector, published, listed, is_default, pack_version_id, start_camera)
      VALUES (${TOWN}, 'whole', 'Whole town', ${db.sql.json(selector as never)}, true, false, false, ${main!.pack_version_id}, ${db.sql.json(camera as never)})`;
    const log: string[] = [];
    const result = await publishTown(db.sql, TOWN, localStore(out), (m) => log.push(m));

    // The count check names far roads as their own line, and every line adds up.
    for (const c of result.countCheck) expect(addsUp(c), JSON.stringify(c)).toBe(true);
    const line = (name: string) => result.countCheck.find((c) => c.layer === name);
    expect(line("crossing past the town line")).toMatchObject({ source: 1, published: 1 });
    expect(line("far past the town line")).toMatchObject({ source: 1, published: 1 });
    expect(line("crossing")).toMatchObject({ source: 1, published: 1 });
    // A layer drawn only past the line has no count of its own as a drawn kind.
    expect(line("far")).toBeUndefined();
    expect(line("weave past the town line")).toMatchObject({ source: 1, published: 1 });
    expect(log.some((l) => l.startsWith("count check far past the town line:"))).toBe(true);

    const ids = Object.fromEntries(
      (
        await db.sql<{ kind: string; id: string }[]>`
          SELECT kind, id::text FROM entities WHERE town_id = ${TOWN} AND kind IN ('crossing_road', 'far_road', 'weave_road')`
      ).map((r) => [r.kind, r.id]),
    );
    const numeric = (id: string) => numericIds([id]).get(id)!;
    const [crossing, far, weave] = [
      numeric(ids.crossing_road!),
      numeric(ids.far_road!),
      numeric(ids.weave_road!),
    ];
    const [towns] = await db.sql`SELECT origin_lon, origin_lat FROM towns WHERE id = ${TOWN}`;
    // The same projection the publish uses, so the comparison is not off by a model of the earth.
    const P = projector({ lon: Number(towns!.origin_lon), lat: Number(towns!.origin_lat), h_m: 0 });
    const eastCm = (lon: number, lat: number) => Math.round(P.toLocal(lon, lat, 0)[0]! * 100);

    const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
    const read = (u: string) => readFileSync(join(out, "data", u));
    const m = ReleaseManifest.parse(JSON.parse(read(live.manifest.url).toString()));
    const pm = PyramidManifest.parse(JSON.parse(read(m.pyramid!.url).toString()));
    const partsOf = (files: { url: string }[], entity: number) =>
      files
        .flatMap((f) => decodeBinary(read(f.url)).features.filter((x) => x.entity_id === entity))
        .map((x) => x.points_cm)
        .sort((a, b) => a[0]![0] - b[0]![0]);
    // The overview is one file; below it a square's own file and the superchunk's far file together are the road.
    const rough = {
      lod2: pm.superchunks.flatMap((s) => (s.lod2 ? [s.lod2] : [])),
      "lod1 and far": pm.superchunks.flatMap((s) => [
        ...s.lod1.map((q) => q.lod1),
        ...(s.far ? [s.far] : []),
      ]),
    };
    for (const files of Object.values(rough)) {
      const parts = partsOf(files, crossing);
      expect(parts.length).toBeGreaterThan(0);
      // Whole: from the road's west end to its east end, past the town line.
      expect(Math.abs(parts[0]![0]![0] - eastCm(CROSSING[0]![0]!, CROSSING[0]![1]!))).toBeLessThanOrEqual(10);
      expect(parts.at(-1)!.at(-1)![0]).toBeGreaterThan(eastCm(EAST_LINE, CROSSING[2]![1]!) + 1000);
      // Drawn once, with no gap over 10 cm at any joint, the town line's included.
      for (let i = 1; i < parts.length; i++) {
        const [end, start] = [parts[i - 1]!.at(-1)!, parts[i]![0]!];
        expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThanOrEqual(10);
        expect(start[0]).toBeGreaterThanOrEqual(end[0] - 10);
      }
      // The road wholly past the line is a strip there too.
      expect(partsOf(files, far).length).toBeGreaterThan(0);
      // A road that leaves the town and comes back keeps the ground past the line between its two crossings: from one
      // end to the other there is no gap over 10 cm, and nothing is drawn twice.
      const weaveParts = partsOf(files, weave);
      const [wStart, wEnd] = [WEAVE[0]!, WEAVE.at(-1)!];
      expect(weaveParts.length).toBeGreaterThan(0);
      expect(Math.abs(weaveParts[0]![0]![0] - eastCm(wStart[0]!, wStart[1]!))).toBeLessThanOrEqual(10);
      // The far side of the loop (east of the line) is there.
      expect(Math.max(...weaveParts.flatMap((p) => p.map(([x]) => x)))).toBeGreaterThan(
        eastCm(EAST_LINE, WEAVE[1]![1]!) + 500,
      );
      // Each part starts where the one before ends, whichever way the parts are ordered by their first corner.
      const chain = weaveParts.map((p) => ({ a: p[0]!, b: p.at(-1)! }));
      let open = 0;
      for (const [i, c] of chain.entries()) {
        const touches = (q: [number, number]) =>
          chain.some((o, k) => k !== i && Math.hypot(o.a[0] - q[0], o.a[1] - q[1]) <= 10) ||
          chain.some((o, k) => k !== i && Math.hypot(o.b[0] - q[0], o.b[1] - q[1]) <= 10);
        open += Number(!touches(c.a)) + Number(!touches(c.b));
      }
      // Only the road's own two ends are free: every other joint meets its neighbour.
      expect(open).toBe(2);
      // The two free ends are the road's own, and the parts add up to its length: nothing is drawn twice.
      const ends = chain
        .flatMap((c) => [c.a, c.b])
        .filter(
          (q) =>
            chain.filter(
              (o) =>
                Math.hypot(o.a[0] - q[0], o.a[1] - q[1]) <= 10 ||
                Math.hypot(o.b[0] - q[0], o.b[1] - q[1]) <= 10,
            ).length === 1,
        );
      const [wStartCm, wEndCm] = [wStart, wEnd].map((w) => P.toLocal(w[0]!, w[1]!, 0).map((v) => v * 100));
      for (const want of [wStartCm!, wEndCm!])
        expect(ends.some((q) => Math.hypot(q[0] - want[0]!, q[1] - want[1]!) <= 10)).toBe(true);
      const lengthCm = (pts: [number, number][]) =>
        pts.slice(1).reduce((t, q, k) => t + Math.hypot(q[0] - pts[k]![0], q[1] - pts[k]![1]), 0);
      const roadCm = lengthCm(
        WEAVE.map(
          (w) =>
            P.toLocal(w[0]!, w[1]!, 0)
              .slice(0, 2)
              .map((v) => v * 100) as [number, number],
        ),
      );
      const partsCm = weaveParts.reduce((t, p) => t + lengthCm(p as [number, number][]), 0);
      expect(Math.abs(partsCm - roadCm)).toBeLessThanOrEqual(roadCm * 0.02 + 20);
    }
    // The far stretch is in a file of its own that the tile index keeps drawn when a square refines to street detail.
    const tileset = JSON.parse(read(pm.tileset.url).toString()) as {
      root: { children?: { children?: { extras?: { far?: boolean }; refine?: string }[] }[] };
    };
    const farTiles = (tileset.root.children ?? []).flatMap((t) =>
      (t.children ?? []).filter((c) => c.extras?.far),
    );
    expect(farTiles.length).toBeGreaterThan(0);
    expect(farTiles.every((t) => t.refine === undefined)).toBe(true);
    expect(
      partsOf(
        pm.superchunks.flatMap((s) => s.lod1.map((q) => q.lod1)),
        far,
      ),
    ).toEqual([]);

    // Street level: the crossing road stops at the town line, and the far road is nowhere.
    const lod0 = pm.superchunks.flatMap((s) => s.chunks.map((c) => c.lod0));
    expect(partsOf(lod0, far)).toEqual([]);
    for (const part of partsOf(lod0, crossing))
      expect(Math.max(...part.map(([x]) => x))).toBeLessThanOrEqual(eastCm(EAST_LINE, CROSSING[2]![1]!) + 10);

    // No chunk's layer file holds the far road. (Walks, fronts and wires are chosen earlier, in the resolver: see past-line-resolve.test.ts.)
    const layerFiles = m.chunks.flatMap((c) => Object.values(c.layers).map((l) => l.url));
    for (const url of layerFiles) expect(read(url).includes(ids.far_road!)).toBe(false);
  },
  300_000,
);
