// Interval claims on a database: Testville ingests and resolves without writing a row twice, a dropped
// fact closes instead of vanishing, "absent" beats a guess, the derivation walk ends on a loop, and
// the backfill turns legacy duplicates into intervals without losing a release beat.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { BACKFILL_TABLES, backfillIntervals, runBackfill } from "../src/backfill";
import { allocateSeq, downstreamClaims } from "../src/db/intervals";
import { currencyCheck, resolveTown } from "../src/resolve";
import { restoreDates } from "../src/restore-dates";
import { revokePackVersion, syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const TV = join(ROOT, "tests/fixtures/packs");
const TOWN = "zz-qq-testville";
const dbs: TestDb[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const fresh = async (label: string) => {
  const d = await freshDatabase(label);
  dbs.push(d);
  return d;
};
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-iv-"));
  dirs.push(d);
  return d;
};

/** A copy of the Testville pack at a new version, with a hook to edit its manifest or data. */
function bumped(version: string, edit: (dir: string, m: Record<string, unknown>) => void = () => {}): string {
  const root = scratch();
  const dir = join(root, "zz-testville");
  cpSync(join(TV, "zz-testville"), dir, { recursive: true });
  const f = join(dir, "pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  m.version = version;
  edit(dir, m);
  writeFileSync(f, JSON.stringify(m));
  return root;
}

async function rowCounts(db: TestDb) {
  const [r] = await db.sql`SELECT
    (SELECT count(*)::int FROM claims) AS claims,
    (SELECT count(*)::int FROM geometry_claims) AS geometry,
    (SELECT count(*)::int FROM entity_links) AS links,
    (SELECT count(*)::int FROM claim_retractions) AS claim_retractions,
    (SELECT count(*)::int FROM geometry_claim_retractions) AS geometry_retractions,
    (SELECT count(*)::int FROM entity_link_retractions) AS link_retractions,
    (SELECT count(*)::int FROM claim_derivations) AS derivations`;
  return r as Record<string, number> & {
    claims: number;
    geometry: number;
    links: number;
    claim_retractions: number;
    geometry_retractions: number;
    link_retractions: number;
    derivations: number;
  };
}

test("a pack version bump with nothing changed, and a resolve rerun, write no duplicate rows", async () => {
  const db = await fresh("iv_same");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  const before = await rowCounts(db);
  expect(before.claims).toBeGreaterThan(0);
  expect(before.geometry).toBeGreaterThan(0);
  expect(before.links).toBeGreaterThan(0);
  expect(before.derivations).toBeGreaterThan(0);
  expect(before.claim_retractions + before.geometry_retractions + before.link_retractions).toBe(0);

  // Same pack, new version, same data: ingest and links repeat everything and write nothing.
  await syncPacks(db.sql, [CORE, bumped("1.0.1")]);
  const [ingested] = await db.sql`SELECT count(*)::int AS n FROM ingest_runs`;
  expect(ingested!.n).toBeGreaterThan(1);
  await resolveTown(db.sql, TOWN);
  await resolveTown(db.sql, TOWN);
  expect(await rowCounts(db)).toEqual(before);

  // Every row is an open interval of the first version's event; the bump only added events.
  const [open] =
    await db.sql`SELECT count(*)::int AS n FROM claims WHERE asserted_seq IS NULL AND source_namespace IS NOT NULL`;
  expect(open!.n).toBe(0);
  const events = await db.sql`SELECT kind, title FROM world_events WHERE town_id = ${TOWN}`;
  expect(events.some((e) => e.title === "zz-testville 1.0.1")).toBe(true);
  expect(events.every((e) => ["pack_ingest", "correction", "estimator_update"].includes(e.kind))).toBe(true);
});

test("a dropped fact is retracted and the claim it closed stays", async () => {
  const db = await fresh("iv_drop");
  await syncPacks(db.sql, [CORE, TV]);
  const find =
    () => db.sql`SELECT c.id, c.asserted_seq::text AS opened FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'built.year'`;
  const [was] = await find();
  expect(was).toBeTruthy();
  const before = await rowCounts(db);

  const dropped = bumped("1.0.2", (dir) => {
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    for (const ft of gj.features) if (ft.properties.ref === "TV-100") ft.properties.built = null;
    writeFileSync(f, JSON.stringify(gj));
  });
  await syncPacks(db.sql, [CORE, dropped]);

  const after = await rowCounts(db);
  expect(after.claims).toBe(before.claims);
  expect(after.geometry).toBe(before.geometry);
  expect(after.claim_retractions).toBe(1);
  const rows = await find();
  expect(rows.map((r) => r.id)).toEqual([was!.id]);
  const [r] = await db.sql`SELECT r.reason, r.retracted_seq::text AS closed, w.title FROM claim_retractions r
    JOIN world_events w ON w.seq = r.retracted_seq WHERE r.claim_id = ${was!.id}`;
  expect(r!.reason).toBe("dropped");
  expect(BigInt(r!.closed)).toBeGreaterThan(BigInt(was!.opened));
  expect(r!.title).toBe("zz-testville 1.0.2");

  // It no longer counts: no recorded or measured built.year survives for that building.
  await resolveTown(db.sql, TOWN);
  const [now] = await db.sql`SELECT r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'built.year'`;
  expect(["measured", "recorded"]).not.toContain(now?.method);

  // Putting the fact back opens a new interval beside the closed one.
  await syncPacks(db.sql, [CORE, bumped("1.0.3")]);
  expect((await find()).length).toBe(2);
});

test("a fact moved to a renamed layer stays open under the new layer", async () => {
  const db = await fresh("iv_move");
  await syncPacks(db.sql, [CORE, TV]);
  const moved = bumped("1.0.4", (_dir, m) => {
    const layers = m.layers as { key: string }[];
    layers.find((l) => l.key === "structures")!.key = "buildings";
  });
  await syncPacks(db.sql, [CORE, moved]);
  const open = await db.sql`SELECT c.external_id FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'built.year'
      AND NOT EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id)`;
  expect(open.length).toBe(1);
  expect(String(open[0]!.external_id).startsWith("buildings/")).toBe(true);
});

test("an absent claim overrides a weaker guess and leaves the key empty", async () => {
  const db = await fresh("iv_absent");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  const roof = () => db.sql`SELECT r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'roof.form'`;
  expect((await roof())[0]!.method).toBe("estimated");

  const root = scratch();
  mkdirSync(join(root, "zz-no-roof"));
  writeFileSync(
    join(root, "zz-no-roof", "pack.json"),
    JSON.stringify({
      name: "zz-no-roof",
      version: "1.0.0",
      kind: "corrections",
      title: "No roof there",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "roof.form",
          value: null,
          absent: true,
          method: "surveyed",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [CORE, TV, root]);
  const [c] =
    await db.sql`SELECT asserted_absent, value FROM claims WHERE key = 'roof.form' AND asserted_absent`;
  expect(c).toMatchObject({ asserted_absent: true, value: null });
  await resolveTown(db.sql, TOWN);
  expect(await roof()).toHaveLength(0);
  // The guess is still on record; the other buildings keep theirs.
  const [est] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'roof.form' AND c.method = 'estimated'`;
  expect(est!.n).toBeGreaterThan(0);
  const [others] = await db.sql`SELECT count(*)::int AS n FROM resolved WHERE key = 'roof.form'`;
  expect(others!.n).toBeGreaterThan(0);
});

test("the derivation walk in SQL follows a chain and ends on a cycle", async () => {
  const db = await fresh("iv_walk");
  await syncPacks(db.sql, [CORE, TV]);
  const ids = (await db.sql`SELECT id FROM claims ORDER BY id LIMIT 6`).map((r) => r.id as string);
  const [a, b, c, d, x, y] = ids as [string, string, string, string, string, string];
  const edge = (p: string, ch: string) =>
    db.sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id) VALUES (${p}, ${ch}) ON CONFLICT DO NOTHING`;
  // a -> b -> c -> d, and a loop x -> y -> x hanging off c.
  for (const [p, ch] of [
    [a, b],
    [b, c],
    [c, d],
    [c, x],
    [x, y],
    [y, x],
  ] as const)
    await edge(p, ch);
  const out = await downstreamClaims(db.sql, [a]);
  expect(out.map((o) => o.id).sort()).toEqual([b, c, d, x, y].sort());
  expect(out.find((o) => o.id === b)!.depth).toBe(1);
  expect(out.find((o) => o.id === d)!.depth).toBe(3);
  expect(await downstreamClaims(db.sql, [])).toEqual([]);
  // Deleting a claim takes its edges with it (the foreign keys cascade).
  await expect(db.sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id)
    VALUES (${a}, '00000000-0000-0000-0000-000000000001')`).rejects.toThrow();
});

test("backfill-intervals collapses legacy duplicates into intervals and keeps every release beat", async () => {
  const db = await fresh("iv_backfill");
  const sql = db.sql;
  await sql`INSERT INTO licenses (id, name, redistribution) VALUES ('l', 'L', 'allowed')`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-bf', 'bf', 'BF', 'R', 'ZZ', 32760, 'none')`;
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('bf-layer', 'layer', 'BF') RETURNING id`;
  const T = (n: number) => new Date(Date.UTC(2026, 0, n));
  const ver: string[] = [];
  const src: string[] = [];
  for (const [i, v] of ["1.0.0", "1.0.1", "1.0.2"].entries()) {
    const [r] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${v}, '{}', ${`m${i}`}, ${`c${i}`}, ${i === 2 ? "active" : "installed"}, ${T(i + 1)}) RETURNING id`;
    ver.push(r!.id);
    const [s] =
      await sql`INSERT INTO sources (pack_version_id, key, title, publisher, connector, license_id, attribution, field_allowlist)
      VALUES (${r!.id}, 'legacy-key', 'S', 'P', 'geojson-file', 'l', 'A', '{}') RETURNING id`;
    src.push(s!.id);
    await sql`INSERT INTO ingest_runs (town_id, pack_version_id, started_at, finished_at) VALUES ('zz-bf', ${r!.id}, ${T(i + 1)}, ${T(i + 1)})`;
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES ('zz-bf', ${p!.id}, ${ver[2]!}, 10)`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('name', 'string', 'Name', ${p!.id}), ('stories', 'integer', 'Stories', ${p!.id})`;
  const ent: string[] = [];
  for (const k of ["e1", "e2"]) {
    const [e] =
      await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES ('zz-bf', 'thing', ${k}, ${ver[0]!}) RETURNING id`;
    ent.push(e!.id);
  }
  const claim = (v: number, e: number, key: string, value: unknown) =>
    sql`INSERT INTO claims (entity_id, key, value, pack_version_id, source_id, method, confidence)
      VALUES (${ent[e]!}, ${key}, ${sql.json(value as never)}, ${ver[v]!}, ${src[v]!}, 'recorded', 'high') RETURNING id`;
  const A: string[] = [];
  for (const v of [0, 1, 2]) A.push((await claim(v, 0, "name", "Oak"))[0]!.id);
  for (const v of [0, 1]) await claim(v, 0, "stories", 2); // gone in 1.0.2
  await claim(0, 1, "name", "X"); // changes in 1.0.1
  for (const v of [1, 2]) await claim(v, 1, "name", "Y");
  // The same outline each version, re-exported with the ring started elsewhere and wound the other way.
  const sq = [
    [174.1, -41.1],
    [174.1004, -41.1],
    [174.1004, -41.0997],
    [174.1, -41.0997],
  ];
  const ring = (pts: number[][]) => JSON.stringify({ type: "Polygon", coordinates: [[...pts, pts[0]]] });
  const outlines = [ring(sq), ring([...sq.slice(2), ...sq.slice(0, 2)].reverse()), ring(sq)];
  const G: string[] = [];
  for (const v of [0, 1, 2])
    G.push(
      (
        await sql`INSERT INTO geometry_claims (entity_id, role, geom, pack_version_id, source_id, method, confidence)
        VALUES (${ent[0]!}, 'footprint', ST_SetSRID(ST_GeomFromGeoJSON(${outlines[v]!}), 4326), ${ver[v]!}, ${src[v]!}, 'measured', 'high') RETURNING id`
      )[0]!.id,
    );
  for (const v of [0, 1, 2])
    await sql`INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence)
      VALUES (${ent[0]!}, ${ent[1]!}, 'near', ${ver[v]!}, 'recorded', 'medium')`;
  // What resolve last picked points at the newest duplicates; two releases were published.
  const [run] =
    await sql`INSERT INTO resolve_runs (town_id, inputs_fingerprint, code_fingerprint) VALUES ('zz-bf', 'i', 'c') RETURNING id`;
  await sql`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, resolve_run_id)
    VALUES (${ent[0]!}, 'name', ${A[2]!}, '"Oak"', 'recorded', 'high', ${run!.id})`;
  await sql`INSERT INTO resolved_geometry (entity_id, role, geometry_claim_id, geom, method, confidence, resolve_run_id)
    SELECT ${ent[0]!}::uuid, 'footprint', id, geom, 'measured', 'high', ${run!.id}::uuid FROM geometry_claims WHERE id = ${G[2]!}`;
  for (const [n, day] of [
    [1, 2],
    [2, 3],
  ] as const)
    await sql`INSERT INTO releases (town_id, seq, resolve_run_id, engine_schema, manifest_sha256, manifest_url, created_at)
      VALUES ('zz-bf', ${n}, ${run!.id}, 1, 'sha', 'file:///m', ${T(day)})`;

  const count = async (t: string) =>
    (await sql.unsafe(`SELECT count(*)::int AS n FROM ${t}`))[0]!.n as number;
  expect([await count("claims"), await count("geometry_claims"), await count("entity_links")]).toEqual([
    8, 3, 3,
  ]);

  // A dry run reports and changes nothing.
  const dry = await backfillIntervals(sql, { dryRun: true });
  expect(dry.claims).toMatchObject({ before: 8, kept: 4, dropped: 4, retracted: 2 });
  expect([await count("claims"), await count("world_events")]).toEqual([8, 0]);

  const r = await backfillIntervals(sql, { remap: { "legacy-key": "survey" } });
  expect(r.claims).toMatchObject({ before: 8, kept: 4, dropped: 4, retracted: 2 });
  expect(r.geometry_claims).toMatchObject({ before: 3, kept: 1, dropped: 2, retracted: 0 });
  expect(r.entity_links).toMatchObject({ before: 3, kept: 1, dropped: 2, retracted: 0 });
  expect([await count("claims"), await count("geometry_claims"), await count("entity_links")]).toEqual([
    4, 1, 1,
  ]);

  // The story: one event per ingest and one per release, in time order; no release beat is lost.
  const events =
    await sql`SELECT seq::text, kind, title, release_id FROM world_events w WHERE town_id = 'zz-bf' ORDER BY w.seq`;
  expect(events).toHaveLength(5);
  expect(events.filter((e) => e.kind === "era_upgrade").map((e) => e.title)).toEqual([
    "release 1",
    "release 2",
  ]);
  const [lost] =
    await sql`SELECT count(*)::int AS n FROM releases r WHERE NOT EXISTS (SELECT 1 FROM world_events w WHERE w.release_id = r.id)`;
  expect(lost!.n).toBe(0);
  expect(events.filter((e) => e.kind === "pack_ingest").map((e) => e.title)).toEqual([
    "bf-layer 1.0.0",
    "bf-layer 1.0.1",
    "bf-layer 1.0.2",
  ]);

  // Intervals: the three-version fact opens at 1.0.0 and stays open; one dropped in 1.0.2 and one replaced in 1.0.1 close.
  const at = (title: string) => events.find((e) => e.title === title)!.seq;
  const [oak] =
    await sql`SELECT asserted_seq::text AS s, source_namespace AS ns, value_hash FROM claims WHERE value = '"Oak"'`;
  expect(oak!.s).toBe(at("bf-layer 1.0.0"));
  expect(oak!.ns).toBe("survey");
  expect(oak!.value_hash).toBeTruthy();
  const closed =
    await sql`SELECT c.key, r.retracted_seq::text AS s FROM claim_retractions r JOIN claims c ON c.id = r.claim_id ORDER BY c.key`;
  expect([...closed].map((c) => ({ key: c.key, s: c.s }))).toEqual([
    { key: "name", s: at("bf-layer 1.0.1") },
    { key: "stories", s: at("bf-layer 1.0.2") },
  ]);
  const [{ n: open }] = (await sql`SELECT count(*)::int AS n FROM claims WHERE asserted_seq IS NULL`) as [
    { n: number },
  ];
  expect(open).toBe(0);
  const [geo] = await sql`SELECT canonical_geom_hash, source_namespace FROM geometry_claims`;
  expect(geo!.canonical_geom_hash).toBeTruthy();
  expect(geo!.source_namespace).toBe("survey");

  // What pointed at a duplicate points at the row that stands for it.
  const [res] =
    await sql`SELECT c.asserted_seq::text AS s FROM resolved r JOIN claims c ON c.id = r.claim_id`;
  expect(res!.s).toBe(at("bf-layer 1.0.0"));
  expect(
    (await sql`SELECT 1 FROM resolved_geometry rg JOIN geometry_claims g ON g.id = rg.geometry_claim_id`)
      .length,
  ).toBe(1);

  // Idempotent, and the append-only guards are back on.
  const again = await backfillIntervals(sql);
  expect(again).toMatchObject({ events: 0, releases: 0, claims: { before: 0 } });
  await expect(sql`DELETE FROM claims`).rejects.toThrow(/append-only/);
  await expect(sql`UPDATE geometry_claims SET role = 'x'`).rejects.toThrow(/append-only/);
});

test("seq allocation climbs above a floor and never goes backwards", async () => {
  const db = await fresh("iv_floor");
  const a = BigInt(await allocateSeq(db.sql));
  const b = BigInt(await allocateSeq(db.sql, String(a + 1000n)));
  expect(b).toBeGreaterThan(a + 1000n);
  const c = BigInt(await allocateSeq(db.sql, "1"));
  expect(c).toBeGreaterThan(b);
});

test("a revoked version's rows do not hide the fact when a later version states it again", async () => {
  const db = await fresh("iv_revoke");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  const edit = (dir: string) => {
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    for (const ft of gj.features) if (ft.properties.ref === "TV-100") ft.properties.built = 1777;
    writeFileSync(f, JSON.stringify(gj));
  };
  await syncPacks(db.sql, [CORE, bumped("1.0.4", edit)]);
  await revokePackVersion(db.sql, "zz-testville", "1.0.4", "test");
  await syncPacks(db.sql, [CORE, bumped("1.0.5", edit)]);
  await resolveTown(db.sql, TOWN);
  const rows = await db.sql`SELECT c.id FROM claims c JOIN entities e ON e.id = c.entity_id
    JOIN pack_versions v ON v.id = c.pack_version_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'built.year' AND c.value = '1777'::jsonb AND v.version = '1.0.5'`;
  expect(rows.length).toBe(1);
});

test("estimates name derived and source claims as parents, and the walk reaches them from a source", async () => {
  const db = await fresh("iv_edges");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  const parents = await db.sql`SELECT DISTINCT p.id FROM claim_derivations d
    JOIN claims p ON p.id = d.parent_claim_id JOIN claims c ON c.id = d.child_claim_id
    WHERE c.method = 'estimated'`;
  expect(parents.length).toBeGreaterThan(0);
  const [root] =
    await db.sql`SELECT d.parent_claim_id AS id FROM claim_derivations d JOIN claims c ON c.id = d.child_claim_id
    WHERE c.method = 'estimated' LIMIT 1`;
  const down = await downstreamClaims(db.sql, [root!.id]);
  expect(down.length).toBeGreaterThan(0);
});

test("backfill-intervals on a database already holding post-migration rows never inverts an interval", async () => {
  const db = await fresh("iv_mixed");
  const sql = db.sql;
  await sql`INSERT INTO licenses (id, name, redistribution) VALUES ('l', 'L', 'allowed')`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-mx', 'mx', 'MX', 'R', 'ZZ', 32760, 'none')`;
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('mx-layer', 'layer', 'MX') RETURNING id`;
  const T = (n: number) => new Date(Date.UTC(2026, 0, n));
  const ver: string[] = [];
  for (const [i, v] of ["1.0.0", "1.0.1", "1.0.2"].entries()) {
    const [r] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${v}, '{}', ${`m${i}`}, ${`c${i}`}, ${i === 2 ? "active" : "installed"}, ${T(i + 1)}) RETURNING id`;
    ver.push(r!.id);
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES ('zz-mx', ${p!.id}, ${ver[2]!}, 10)`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('name', 'string', 'Name', ${p!.id})`;
  const [e] =
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES ('zz-mx', 'thing', 'e1', ${ver[0]!}) RETURNING id`;
  // The newest version was synced after the migration: it has an event and an open interval already.
  const early = await allocateSeq(sql);
  await sql`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, pack_version_id)
    VALUES (${early}::bigint, 'zz-mx', ${T(3)}, 'pack_ingest', 'mx-layer 1.0.2', ${ver[2]!})`;
  await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace, external_id, value_hash, asserted_seq)
    VALUES (${e!.id}, 'name', '"Oak"', ${ver[2]!}, 'recorded', 'high', 'pack:mx-layer', 'manifest/thing/e1', opentown_value_hash('"Oak"'::jsonb), ${early}::bigint)`;
  // Older versions are legacy rows, one of which the newest no longer repeats.
  for (const v of [0, 1])
    await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
      VALUES (${e!.id}, 'name', '"Elm"', ${ver[v]!}, 'recorded', 'high')`;
  await backfillIntervals(sql);
  const bad = await sql`SELECT c.id FROM claims c JOIN claim_retractions r ON r.claim_id = c.id
    WHERE c.asserted_seq IS NOT NULL AND r.retracted_seq <= c.asserted_seq`;
  expect(bad.length).toBe(0);
  const open = await sql`SELECT count(*)::int AS n FROM claims c WHERE c.asserted_seq IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id)`;
  expect(open[0]!.n).toBe(1);
});

async function mixedTown(name: string, slug: string) {
  const db = await fresh(name);
  const sql = db.sql;
  const town = `zz-${slug}`;
  await sql`INSERT INTO licenses (id, name, redistribution) VALUES ('l', 'L', 'allowed')`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES (${town}, ${slug}, 'MX', 'R', 'ZZ', 32760, 'none')`;
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES (${`${slug}-layer`}, 'layer', 'MX') RETURNING id`;
  const T = (n: number) => new Date(Date.UTC(2026, 0, n));
  const ver: string[] = [];
  for (const [i, v] of ["1.0.0", "1.0.1", "1.0.2"].entries()) {
    const [r] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${v}, '{}', ${`m${i}`}, ${`c${i}`}, ${i === 2 ? "active" : "installed"}, ${T(i + 1)}) RETURNING id`;
    ver.push(r!.id);
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES (${town}, ${p!.id}, ${ver[2]!}, 10)`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('name', 'string', 'Name', ${p!.id})`;
  const [e] =
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES (${town}, 'thing', 'e1', ${ver[0]!}) RETURNING id`;
  const early = await allocateSeq(sql);
  await sql`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, pack_version_id)
    VALUES (${early}::bigint, ${town}, ${T(3)}, 'pack_ingest', ${`${slug}-layer 1.0.2`}, ${ver[2]!})`;
  return { sql, ver, entity: e!.id as string, early, slug };
}

test("backfill-intervals folds a fact held by legacy versions and a synced one into one interval", async () => {
  const { sql, ver, entity, early, slug } = await mixedTown("iv_span", "sp");
  await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace, external_id, value_hash, asserted_seq)
    VALUES (${entity}, 'name', '"Oak"', ${ver[2]!}, 'recorded', 'high', ${`pack:${slug}-layer`}, 'manifest/thing/e1', opentown_value_hash('"Oak"'::jsonb), ${early}::bigint)`;
  for (const v of [0, 1])
    await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
      VALUES (${entity}, 'name', '"Oak"', ${ver[v]!}, 'recorded', 'high')`;
  await backfillIntervals(sql);
  const rows = await sql`SELECT c.id, c.asserted_seq, r.claim_id AS closed FROM claims c
    LEFT JOIN claim_retractions r ON r.claim_id = c.id`;
  expect(rows.length).toBe(1);
  expect(rows[0]!.closed).toBeNull();
  const first = await sql`SELECT min(seq) AS s FROM world_events`;
  expect(String(rows[0]!.asserted_seq)).toBe(String(first[0]!.s));
});

test("--remap-source closes the old row only where the same open fact already carries the new key", async () => {
  const { sql, ver, entity, early } = await mixedTown("iv_remap", "rm");
  const row = (ns: string, ext: string, value: string, v: number) =>
    sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace, external_id, value_hash, asserted_seq)
      VALUES (${entity}, 'name', ${value}::text::jsonb, ${ver[v]!}, 'recorded', 'high', ${ns}, ${ext}, opentown_value_hash(${value}::text::jsonb), ${early}::bigint)`;
  await row("old", "a", '"Same"', 2);
  await row("new", "b", '"Same"', 2);
  await row("old", "c", '"Other"', 2);
  await backfillIntervals(sql, { remap: { old: "new" } });
  const open = await sql`SELECT c.value #>> '{}' AS v, c.source_namespace AS ns FROM claims c
    WHERE NOT EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id) ORDER BY 1`;
  expect(open.map((r) => `${r.v}:${r.ns}`)).toEqual(["Other:new", "Same:new"]);
});

test("backfill-intervals moves every event of a synced version, so an inherited end never precedes the start", async () => {
  const { sql, ver, entity, early, slug } = await mixedTown("iv_secondary", "sc");
  // The synced version also has a second event (the one a link or retraction step writes), and ends the fact there.
  const second = await allocateSeq(sql);
  await sql`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, pack_version_id)
    VALUES (${second}::bigint, ${`zz-sc`}, ${new Date(Date.UTC(2026, 0, 3))}, 'pack_ingest', 'sc-layer links removed', ${ver[2]!})`;
  const [c] =
    await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace, external_id, value_hash, asserted_seq)
    VALUES (${entity}, 'name', '"Oak"', ${ver[2]!}, 'recorded', 'high', ${`pack:${slug}-layer`}, 'manifest/thing/e1', opentown_value_hash('"Oak"'::jsonb), ${early}::bigint) RETURNING id`;
  await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    VALUES (${c!.id}, ${second}::bigint, 'superseded', ${ver[2]!})`;
  for (const v of [0, 1])
    await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
      VALUES (${entity}, 'name', '"Oak"', ${ver[v]!}, 'recorded', 'high')`;
  await backfillIntervals(sql);
  const rows = await sql`SELECT c.asserted_seq AS a, r.retracted_seq AS r FROM claims c
    JOIN claim_retractions r ON r.claim_id = c.id`;
  expect(rows.length).toBe(1);
  expect(BigInt(rows[0]!.r)).toBeGreaterThan(BigInt(rows[0]!.a));
  const events = await sql`SELECT pack_version_id AS v FROM world_events w ORDER BY w.seq`;
  expect(events.map((x) => x.v)).toEqual([ver[0], ver[1], ver[2], ver[2]]);
});

/** A post-migration claim of the town's one entity, open unless a retraction is given. */
async function postClaim(
  t: Awaited<ReturnType<typeof mixedTown>>,
  version: string,
  value: string,
  retractVersion?: string,
) {
  const seq = await allocateSeq(t.sql);
  const [c] =
    await t.sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace, external_id, value_hash, asserted_seq)
    VALUES (${t.entity}, 'name', ${t.sql.json(value)}, ${version}, 'recorded', 'high', ${`pack:${t.slug}-layer`}, 'manifest/thing/e1',
      opentown_value_hash(${t.sql.json(value)}), ${seq}::bigint) RETURNING id`;
  if (retractVersion)
    await t.sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
      VALUES (${c!.id}, ${await allocateSeq(t.sql)}::bigint, 'dropped', ${retractVersion})`;
  return c!.id as string;
}

const legacyClaim = (t: Awaited<ReturnType<typeof mixedTown>>, version: string, value: string) =>
  t.sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
    VALUES (${t.entity}, 'name', ${t.sql.json(value)}, ${version}, 'recorded', 'high')`;

test("backfill-intervals never folds across a retracted post-migration row or deletes an open one", async () => {
  const t = await mixedTown("iv_fold", "fo");
  await legacyClaim(t, t.ver[0]!, "Oak");
  const gone = await postClaim(t, t.ver[1]!, "Oak", t.ver[2]!);
  const open = await postClaim(t, t.ver[2]!, "Oak");
  await backfillIntervals(t.sql);
  const rows = await t.sql`SELECT id FROM claims WHERE id IN (${gone}, ${open})`;
  expect(rows.length).toBe(2);
  const [r] = await t.sql`SELECT count(*)::int AS n FROM claim_retractions WHERE claim_id = ${open}`;
  expect(r!.n).toBe(0);
  const [g] = await t.sql`SELECT count(*)::int AS n FROM claim_retractions WHERE claim_id = ${gone}`;
  expect(g!.n).toBe(1);
});

test("backfill-intervals keeps a retracted and an open post-migration row of one version after a legacy row", async () => {
  const t = await mixedTown("iv_same", "sv");
  await legacyClaim(t, t.ver[0]!, "Oak");
  const gone = await postClaim(t, t.ver[1]!, "Oak", t.ver[1]!);
  const open = await postClaim(t, t.ver[1]!, "Oak");
  await backfillIntervals(t.sql);
  const rows = await t.sql`SELECT id FROM claims WHERE id IN (${gone}, ${open})`;
  expect(rows.length).toBe(2);
  const [r] = await t.sql`SELECT count(*)::int AS n FROM claim_retractions WHERE claim_id = ${open}`;
  expect(r!.n).toBe(0);
  const [g] = await t.sql`SELECT count(*)::int AS n FROM claim_retractions WHERE claim_id = ${gone}`;
  expect(g!.n).toBe(1);
});

test("backfill-intervals never leaves a post-migration row as the keeper of a run that drops another", async () => {
  const t = await mixedTown("iv_keeper", "kp");
  const first = await postClaim(t, t.ver[0]!, "Oak", t.ver[1]!);
  await legacyClaim(t, t.ver[1]!, "Oak");
  const open = await postClaim(t, t.ver[2]!, "Oak");
  await backfillIntervals(t.sql);
  const rows = await t.sql`SELECT id FROM claims WHERE id IN (${first}, ${open})`;
  expect(rows.length).toBe(2);
  const [r] = await t.sql`SELECT count(*)::int AS n FROM claim_retractions WHERE claim_id = ${open}`;
  expect(r!.n).toBe(0);
  const live = await t.sql`SELECT count(*)::int AS n FROM claims WHERE asserted_seq IS NULL`;
  expect(live[0]!.n).toBe(0);
});

test("backfill-intervals leaves rows of a revoked version alone, and a second run writes nothing", async () => {
  const t = await mixedTown("iv_twice", "tw");
  await legacyClaim(t, t.ver[0]!, "Oak");
  await legacyClaim(t, t.ver[1]!, "Oak");
  await legacyClaim(t, t.ver[1]!, "Elm");
  await t.sql`UPDATE pack_versions SET status = 'revoked' WHERE id = ${t.ver[1]!}`;
  const first = await backfillIntervals(t.sql);
  expect(first.claims.before).toBe(first.claims.kept + first.claims.dropped);
  const snap = async () => ({
    claims: await t.sql`SELECT id, asserted_seq::text FROM claims ORDER BY id`,
    ret: await t.sql`SELECT claim_id, retracted_seq::text FROM claim_retractions ORDER BY claim_id`,
    events: await t.sql`SELECT seq::text, kind, title FROM world_events w ORDER BY w.seq`,
  });
  const before = await snap();
  const again = await backfillIntervals(t.sql);
  expect(again.claims.before).toBe(0);
  expect(again.events).toBe(0);
  expect(await snap()).toEqual(before);
});

/** The estimates a release read before the backfill (its version's rows) and after (the intervals open at its event). */
async function estimatesAt(db: TestDb, releaseId: string, versionId: string) {
  const before = await db.sql`SELECT e.stable_key AS e, c.key AS k, c.value::text AS v FROM claims c
    JOIN entities e ON e.id = c.entity_id WHERE c.pack_version_id = ${versionId} AND c.asserted_seq IS NULL
    ORDER BY 1, 2, 3`;
  const after = await db.sql`SELECT e.stable_key AS e, c.key AS k, c.value::text AS v FROM claims c
    JOIN entities e ON e.id = c.entity_id
    JOIN world_events w ON w.release_id = ${releaseId}
    WHERE c.asserted_seq <= w.seq AND NOT EXISTS (SELECT 1 FROM claim_retractions r
      WHERE r.claim_id = c.id AND r.retracted_seq <= w.seq)
    ORDER BY 1, 2, 3`;
  return { before: [...before].map((r) => ({ ...r })), after: [...after].map((r) => ({ ...r })) };
}

test("backfill-intervals folds three full estimate sets to one row per fact and every release reads back its own", async () => {
  const db = await fresh("iv_estimates");
  const sql = db.sql;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-es', 'es', 'ES', 'R', 'ZZ', 32760, 'none')`;
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('core-estimates', 'core', 'Estimates') RETURNING id`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('size', 'integer', 'Size', ${p!.id})`;
  const T = (n: number) => new Date(Date.UTC(2026, 0, n));
  const sets: [string, number][][] = [
    [
      ["a", 1],
      ["b", 2],
    ],
    [
      ["a", 1],
      ["b", 3],
    ],
    [
      ["a", 1],
      ["b", 3],
      ["c", 5],
    ],
  ];
  const ver: string[] = [];
  const ent = new Map<string, string>();
  for (const [i, set] of sets.entries()) {
    const [v] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${`0.0.0-${i}`}, '{}', ${`m${i}`}, ${`c${i}`}, ${i === 2 ? "active" : "installed"}, ${T(2 * i + 1)}) RETURNING id`;
    ver.push(v!.id);
    for (const [k, n] of set) {
      if (!ent.has(k)) {
        const [e] =
          await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES ('zz-es', 'thing', ${k}, ${v!.id}) RETURNING id`;
        ent.set(k, e!.id);
      }
      await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
        VALUES (${ent.get(k)!}, 'size', ${sql.json(n)}, ${v!.id}, 'estimated', 'low')`;
    }
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES ('zz-es', ${p!.id}, ${ver[2]!}, 0)`;
  const [run] =
    await sql`INSERT INTO resolve_runs (town_id, inputs_fingerprint, code_fingerprint) VALUES ('zz-es', 'i', 'c') RETURNING id`;
  const rel: string[] = [];
  for (const i of [0, 1, 2]) {
    const [r] =
      await sql`INSERT INTO releases (town_id, seq, resolve_run_id, engine_schema, manifest_sha256, manifest_url, created_at)
      VALUES ('zz-es', ${i + 1}, ${run!.id}, 1, 'sha', 'file:///m', ${T(2 * i + 2)}) RETURNING id`;
    rel.push(r!.id);
    await sql`INSERT INTO release_packs (release_id, pack_version_id, precedence) VALUES (${r!.id}, ${ver[i]!}, 0)`;
  }
  const before = [] as Awaited<ReturnType<typeof estimatesAt>>["before"][];
  for (const i of [0, 1, 2]) before.push((await estimatesAt(db, rel[i]!, ver[i]!)).before);

  const r = await backfillIntervals(sql);
  expect(r.claims).toMatchObject({ before: 7, kept: 4, dropped: 3 });
  const [{ n }] = (await sql`SELECT count(*)::int AS n FROM claims`) as [{ n: number }];
  expect(n).toBe(4);
  // Every release keeps its event, and what each one read is what the intervals say at its event.
  const [lost] =
    await sql`SELECT count(*)::int AS n FROM releases r WHERE NOT EXISTS (SELECT 1 FROM world_events w WHERE w.release_id = r.id)`;
  expect(lost!.n).toBe(0);
  for (const i of [0, 1, 2]) expect((await estimatesAt(db, rel[i]!, ver[i]!)).after).toEqual(before[i]!);
  // A repeat changes nothing.
  const counts = await rowCounts(db);
  expect(await backfillIntervals(sql)).toMatchObject({ events: 0, releases: 0, claims: { before: 0 } });
  expect(await rowCounts(db)).toEqual(counts);
});

test("after the backfill an unchanged sync writes no estimate rows, and a changed estimate closes the old interval", async () => {
  const db = await fresh("iv_estimates_sync");
  const sql = db.sql;
  const packs = [CORE, TV];
  await syncPacks(sql, packs);
  await resolveTown(sql, TOWN);
  const estimateRows = async () =>
    sql<{ id: string; stable_key: string; value: unknown; seq: string | null; closed: string | null }[]>`
      SELECT c.id, e.stable_key, c.value, c.asserted_seq::text AS seq, r.claim_id::text AS closed FROM claims c
      JOIN entities e ON e.id = c.entity_id JOIN pack_versions v ON v.id = c.pack_version_id
      JOIN packs p ON p.id = v.pack_id AND p.name = 'core-estimates'
      LEFT JOIN claim_retractions r ON r.claim_id = c.id`;
  const written = await estimateRows();
  expect(written.length).toBeGreaterThan(0);
  // Every estimate is an interval row from the first write.
  expect(written.every((r) => r.seq !== null)).toBe(true);
  await backfillIntervals(sql);
  const folded = await rowCounts(db);
  expect(await estimateRows()).toHaveLength(written.length);
  // An unchanged sync and resolve, and an estimator "change" that says the same, write nothing.
  await syncPacks(sql, packs);
  await resolveTown(sql, TOWN);
  await sql`UPDATE pack_versions SET content_sha256 = 'changed' WHERE id IN (
    SELECT v.id FROM pack_versions v JOIN packs p ON p.id = v.pack_id WHERE p.name = 'core-estimates')`;
  await resolveTown(sql, TOWN);
  expect(await rowCounts(db)).toEqual(folded);

  // A changed input: the estimates it touches close at one event and open anew; nothing else moves.
  const dir = scratch();
  mkdirSync(join(dir, "one"), { recursive: true });
  writeFileSync(
    join(dir, "one", "pack.json"),
    JSON.stringify({
      name: "zz-one",
      version: "1.0.0",
      kind: "corrections",
      title: "One house",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "roof.form",
          value: "hip",
          method: "observed_photo",
        },
      ],
    }),
  );
  await syncPacks(sql, [...packs, dir]);
  await resolveTown(sql, TOWN);
  const known = new Set(written.map((r) => r.id));
  const after = await estimateRows();
  const added = after.filter((r) => !known.has(r.id));
  expect(added.every((r) => r.stable_key === "TV-100" && r.seq !== null)).toBe(true);
  // What was replaced was an open interval of the changed house: a replaced guess is not kept as history,
  // so it is gone with its closing, and nothing was left as a bare null row.
  const nowIds = new Set(after.map((r) => r.id));
  const replaced = written.filter((r) => !nowIds.has(r.id));
  expect(replaced.length).toBeGreaterThan(0);
  for (const r of replaced) expect(r.stable_key).toBe("TV-100");
  expect(after.some((r) => known.has(r.id) && r.closed)).toBe(false);
  expect(after.some((r) => r.value === null && r.seq === null)).toBe(false);
  // A repeat backfill finds nothing to fold, and a second unchanged resolve writes nothing.
  const settled = await rowCounts(db);
  expect(await backfillIntervals(sql)).toMatchObject({ claims: { before: 0 } });
  await resolveTown(sql, TOWN);
  expect(await rowCounts(db)).toEqual(settled);
});

test("every foreign key to claims, geometry_claims and entity_links has an index that leads with it", async () => {
  const db = await fresh("iv_fk_index");
  const bare = await db.sql`SELECT c.conrelid::regclass::text AS tbl, c.conname FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid IN ('claims'::regclass, 'geometry_claims'::regclass, 'entity_links'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indpred IS NULL
        AND i.indkey[0] = c.conkey[1])`;
  expect([...bare].map((r) => `${r.tbl}: ${r.conname}`)).toEqual([]);
});

/** Production's shape in small: many facts, each already closed by a retraction. Returns the claim ids. */
async function seedRetractedClaims(db: TestDb, n: number): Promise<string[]> {
  const sql = db.sql;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-rt', 'rt', 'RT', 'R', 'ZZ', 32760, 'none')`;
  const [p] = await sql`INSERT INTO packs (name, kind, title) VALUES ('core-rt', 'core', 'RT') RETURNING id`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('size', 'integer', 'Size', ${p!.id})`;
  const [v] =
    await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status)
    VALUES (${p!.id}, '0.0.1', '{}', 'm', 'c', 'active') RETURNING id`;
  const [e] =
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES ('zz-rt', 'thing', 'a', ${v!.id}) RETURNING id`;
  const ids = await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence)
    SELECT ${e!.id}, 'size', to_jsonb(g), ${v!.id}, 'recorded', 'high' FROM generate_series(1, ${n}::int) g RETURNING id`;
  await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason)
    SELECT id, 1, 'dropped' FROM claims`;
  return ids.map((r) => r.id as string);
}

test("backfill-intervals measures the retraction tables first, so finding retractions never reads a whole table", async () => {
  const db = await fresh("iv_stale_stats");
  const sql = db.sql;
  const ids = await seedRetractedClaims(db, 3000);
  // What a restored copy can carry: the retraction tables are called empty.
  await sql`UPDATE pg_class SET relpages = 1, reltuples = 0
    WHERE oid IN ('claim_retractions'::regclass, 'geometry_claim_retractions'::regclass, 'entity_link_retractions'::regclass)`;

  await backfillIntervals(sql);

  const [stats] =
    await sql`SELECT reltuples::int AS n FROM pg_class WHERE oid = 'claim_retractions'::regclass`;
  expect(stats!.n).toBeGreaterThan(1000);
  // The shape of the backfill's deletes: a few claims by id, each meeting its retraction.
  const some = ids.slice(0, 3);
  const plan = (
    await sql`EXPLAIN SELECT 1 FROM claims c JOIN claim_retractions r ON r.claim_id = c.id WHERE c.id = ANY(${some}::uuid[])`
  )
    .map((r) => r["QUERY PLAN"] as string)
    .join("\n");
  expect(plan).toContain("claim_retractions_pkey");
  expect(plan).not.toContain("Seq Scan on claim_retractions");
});

/** Runs `work` with Postgres' own cleaning off: while it analyzes any table here, VACUUM FULL must keep dead rows. */
async function withoutAutovacuum<T>(sql: TestDb["sql"], work: () => Promise<T>): Promise<T> {
  await sql`ALTER SYSTEM SET autovacuum = off`;
  try {
    await sql`SELECT pg_reload_conf()`;
    // One that already started ends within moments.
    for (let i = 0; i < 300; i++) {
      const busy = await sql`SELECT 1 FROM pg_stat_activity
        WHERE backend_type = 'autovacuum worker' AND datname = current_database()`;
      const [off] = await sql`SELECT current_setting('autovacuum') = 'off' AS off`;
      if (!busy.length && off!.off) return await work();
      await Bun.sleep(100);
    }
    throw new Error("Postgres' own cleaning did not stop in 30 s");
  } finally {
    await sql`ALTER SYSTEM RESET autovacuum`;
    await sql`SELECT pg_reload_conf()`;
  }
}

test("--vacuum-full leaves no table the backfill touched with empty space, and the report holds both sizes", async () => {
  const db = await fresh("iv_vacuum_full");
  const sql = db.sql;
  await seedRetractedClaims(db, 3000);
  // Empty space in a side table: most of its rows go before the backfill runs.
  await sql`DELETE FROM claim_retractions WHERE claim_id NOT IN (SELECT claim_id FROM claim_retractions LIMIT 100)`;
  const size = async (t: string) => {
    const [r] = await sql`SELECT pg_total_relation_size(${t}::regclass)::text AS n`;
    return Number(r!.n);
  };
  const swollen = await size("claim_retractions");

  const report = await withoutAutovacuum(sql, async () => runBackfill(db.url, { vacuumFull: true }));

  expect(report.bytes_before).toBeGreaterThan(0);
  expect(report.bytes_after).toBeGreaterThan(0);
  expect(report.database_bytes_before).toBeGreaterThan(0);
  expect(report.database_bytes_after).toBeGreaterThan(0);
  expect(await size("claim_retractions")).toBeLessThan(swollen);
  // Nothing left to give back: compacting every table in the schema again changes no table's size.
  // Extension-owned tables (PostGIS's spatial_ref_sys) are not the application's and are never compacted.
  const tables = (
    await sql`
      SELECT c.relname AS tablename FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
      ORDER BY c.relname`
  ).map((r) => r.tablename as string);
  for (const t of BACKFILL_TABLES) expect(tables).toContain(t);
  const settled = new Map<string, number>();
  for (const t of tables) settled.set(t, await size(`"${t}"`));
  await sql.unsafe(`VACUUM FULL ${tables.map((t) => `"${t}"`).join(", ")}`);
  for (const t of tables) expect([t, await size(`"${t}"`)]).toEqual([t, settled.get(t)!]);
});

// Three versions of one pack each repeat the same claim with a later date; only the middle one has a note and
// each has its own source row of one key. `layerDate` is the date the manifest's layer states, if any.
const DATES = ["2020-01-01", "2021-02-02", "2022-03-03"];
const CLAIM_IDS = [
  "00000000-0000-4000-8000-0000000000a1",
  "00000000-0000-4000-8000-0000000000a2",
  "00000000-0000-4000-8000-0000000000a3",
];
const SOURCE_IDS = [
  "00000000-0000-4000-8000-0000000000b1",
  "00000000-0000-4000-8000-0000000000b2",
  "00000000-0000-4000-8000-0000000000b3",
];
async function seedRepeats(sql: TestDb["sql"], layerDate?: string) {
  await sql`INSERT INTO licenses (id, name, redistribution) VALUES ('l', 'L', 'allowed')`;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum)
    VALUES ('zz-rd', 'rd', 'RD', 'R', 'ZZ', 32760, 'none')`;
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('rd-layer', 'layer', 'RD') RETURNING id`;
  const manifest = { layers: [{ key: "things", ...(layerDate ? { geometry_as_of: layerDate } : {}) }] };
  const ver: string[] = [];
  for (const [i, v] of ["1.0.0", "1.0.1", "1.0.2"].entries()) {
    const [r] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${v}, ${sql.json(manifest)}, ${`m${i}`}, ${`c${i}`}, ${i === 2 ? "active" : "installed"}, ${new Date(Date.UTC(2026, 0, i + 1))}) RETURNING id`;
    ver.push(r!.id);
    await sql`INSERT INTO ingest_runs (town_id, pack_version_id, started_at, finished_at) VALUES ('zz-rd', ${r!.id}, ${new Date(Date.UTC(2026, 0, i + 1))}, ${new Date(Date.UTC(2026, 0, i + 1))})`;
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES ('zz-rd', ${p!.id}, ${ver[2]!}, 10)`;
  await sql`INSERT INTO attribute_defs (key, value_type, label, defined_by_pack_id) VALUES ('name', 'string', 'Name', ${p!.id})`;
  const [e] =
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id) VALUES ('zz-rd', 'thing', 'e1', ${ver[0]!}) RETURNING id`;
  const sources: string[] = [];
  for (const v of [0, 1, 2]) {
    const [src] =
      await sql`INSERT INTO sources (id, pack_version_id, key, title, publisher, connector, license_id, attribution, field_allowlist)
      VALUES (${SOURCE_IDS[v]!}, ${ver[v]!}, 'src', 'S', 'P', 'geojson-file', 'l', 'A', '{}') RETURNING id`;
    sources.push(src!.id);
    await sql`INSERT INTO layers (pack_version_id, key, title, entity_kind, geometry_type, source_id, mapping)
      VALUES (${ver[v]!}, 'things', 'Things', 'thing', 'Point', ${src!.id}, '{}')`;
    await sql`INSERT INTO claims (id, entity_id, key, value, pack_version_id, source_id, method, confidence, as_of, note)
      VALUES (${CLAIM_IDS[v]!}, ${e!.id}, 'name', '"Oak"', ${ver[v]!}, ${src!.id}, 'recorded', 'high',
        ${DATES[v]!}, ${v === 1 ? "checked on site" : null})`;
  }
  return { source: SOURCE_IDS[2]! };
}
const standing = async (sql: TestDb["sql"]) =>
  (await sql`SELECT id, as_of::text AS as_of, note, source_id FROM claims`)[0]!;
const guardIsOn = async (sql: TestDb["sql"]) => {
  const rows = await sql`SELECT tgenabled FROM pg_trigger WHERE tgname = 'claims_append_only'`;
  expect(rows.map((r) => r.tgenabled)).toEqual(["O"]);
  await expect(sql`UPDATE claims SET note = 'x'`).rejects.toThrow(/append-only/);
};

test("backfill-intervals folding repeats keeps the newest date and never drops a source or a note", async () => {
  const db = await fresh("iv_fold_dates");
  const { source } = await seedRepeats(db.sql);
  await backfillIntervals(db.sql);
  const row = await standing(db.sql);
  expect(row.id).toBe(CLAIM_IDS[0]!);
  expect(row.as_of).toBe(DATES[2]!);
  expect(row.note).toBe("checked on site");
  expect(row.source_id).toBe(source);
});

test("restore-dates puts back the folded dates, source and note, leaves edit days blank, and the guard is back on", async () => {
  const backup = await fresh("rd_backup");
  const live = await fresh("rd_live");
  const { source } = await seedRepeats(backup.sql, "2019-09-09");
  await seedRepeats(live.sql, "2019-09-09");
  // The live copy was folded the old way: the earliest row alone, with its own date and nothing else.
  await backfillIntervals(live.sql);
  await live.sql`ALTER TABLE claims DISABLE TRIGGER claims_append_only`;
  await live.sql`UPDATE claims SET as_of = ${DATES[0]!}, note = NULL, source_id = ${SOURCE_IDS[0]!}`;
  await live.sql`ALTER TABLE claims ENABLE TRIGGER claims_append_only`;

  // A dry run reports and writes nothing.
  const dry = await restoreDates(live.sql, backup.sql, { dryRun: true });
  expect(dry).toMatchObject({ runs: 1, restored: 1, editDayOnly: 0, dryRun: true });
  expect((await standing(live.sql)).as_of).toBe(DATES[0]!);
  await guardIsOn(live.sql);

  const r = await restoreDates(live.sql, backup.sql);
  expect(r).toMatchObject({ runs: 1, restored: 1, editDayOnly: 0 });
  expect(await standing(live.sql)).toMatchObject({
    as_of: DATES[2]!,
    note: "checked on site",
    source_id: source,
  });
  await guardIsOn(live.sql);
  // A second run has nothing left to do.
  expect(await restoreDates(live.sql, backup.sql)).toMatchObject({ runs: 1, restored: 0 });
  await guardIsOn(live.sql);
});

test("restore-dates leaves a date that is only the source's edit day blank, and counts it", async () => {
  const backup = await fresh("rd_edit_backup");
  const live = await fresh("rd_edit_live");
  await seedRepeats(backup.sql); // the layer states no date of its own: every as_of is an edit day
  await seedRepeats(live.sql);
  await backfillIntervals(live.sql);
  await live.sql`ALTER TABLE claims DISABLE TRIGGER claims_append_only`;
  await live.sql`UPDATE claims SET as_of = NULL, note = NULL`;
  await live.sql`ALTER TABLE claims ENABLE TRIGGER claims_append_only`;
  const r = await restoreDates(live.sql, backup.sql);
  expect(r).toMatchObject({ runs: 1, restored: 1, editDayOnly: 3 });
  expect(await standing(live.sql)).toMatchObject({ as_of: null, note: "checked on site" });
  await guardIsOn(live.sql);
});

test("restore-dates puts the guard back and keeps every row when a run fails after writing", async () => {
  const backup = await fresh("rd_fail_backup");
  const live = await fresh("rd_fail_live");
  await seedRepeats(backup.sql, "2019-09-09");
  await seedRepeats(live.sql, "2019-09-09");
  await backfillIntervals(live.sql);
  await live.sql`ALTER TABLE claims DISABLE TRIGGER claims_append_only`;
  await live.sql`UPDATE claims SET as_of = ${DATES[0]!}, note = NULL`;
  await live.sql`ALTER TABLE claims ENABLE TRIGGER claims_append_only`;
  const failing = restoreDates(live.sql, backup.sql, {
    log: () => {
      throw new Error("stopped after writing");
    },
  });
  await expect(failing).rejects.toThrow(/stopped after writing/);
  // The write was rolled back with the transaction, and the guard is on.
  expect((await standing(live.sql)).as_of).toBe(DATES[0]!);
  await guardIsOn(live.sql);
});

// Derived claims copy their source and date from the claim they came from; their own pack has no layers, so the
// layer to ask whether that date is only an edit day is the one of the source's own pack version.
const DERIVED_IDS = ["00000000-0000-4000-8000-0000000000d1", "00000000-0000-4000-8000-0000000000d2"];
async function seedDerived(sql: TestDb["sql"], datesFrom: string[], first: boolean) {
  const [p] =
    await sql`INSERT INTO packs (name, kind, title) VALUES ('core-derived', 'core', 'core-derived') RETURNING id`;
  const [e] = await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
      SELECT 'zz-rd', 'building', 'b1', id FROM pack_versions LIMIT 1 RETURNING id`;
  for (const [i, d] of datesFrom.entries()) {
    const [v] =
      await sql`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status, installed_at)
      VALUES (${p!.id}, ${`2.0.${i}`}, '{}'::jsonb, ${`dm${i}`}, ${`dc${i}`}, ${i === datesFrom.length - 1 ? "active" : "installed"}, ${new Date(Date.UTC(2026, 1, i + 1))}) RETURNING id`;
    await sql`INSERT INTO ingest_runs (town_id, pack_version_id, started_at, finished_at) VALUES ('zz-rd', ${v!.id}, now(), now())`;
    if (i === 0)
      await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES ('zz-rd', ${p!.id}, ${v!.id}, 5)`;
    if (first && i > 0) continue;
    await sql`INSERT INTO claims (id, entity_id, key, value, pack_version_id, source_id, method, confidence, as_of)
      VALUES (${DERIVED_IDS[first ? 0 : i]!}, ${e!.id}, 'name', '"Oak"', ${v!.id}, ${SOURCE_IDS[0]!}, 'derived', 'high', ${first ? null : d})`;
  }
}

test("restore-dates leaves a derived claim's edit-day date blank when its source layer states no date", async () => {
  const backup = await fresh("rd_derived_backup");
  const live = await fresh("rd_derived_live");
  await seedRepeats(backup.sql);
  await seedRepeats(live.sql);
  await seedDerived(backup.sql, ["2021-01-01", "2022-02-02"], false);
  await seedDerived(live.sql, ["2021-01-01", "2022-02-02"], true);
  const r = await restoreDates(live.sql, backup.sql);
  expect(r.editDayOnly).toBeGreaterThanOrEqual(2);
  const [d] = await live.sql`SELECT as_of::text AS as_of FROM claims WHERE id = ${DERIVED_IDS[0]!}`;
  expect(d!.as_of).toBeNull();
  await guardIsOn(live.sql);
});

/** The Testville structures read each record's date from the `surveyed` column; `later` names the records dated again. */
function surveyed(version: string, dates: Record<string, string>, fallback = "2020-05-01") {
  return bumped(version, (dir, m) => {
    (m.layers as Record<string, unknown>[])[0]!.true_date = { column: "surveyed", format: "iso" };
    delete (m.layers as Record<string, unknown>[])[0]!.geometry_as_of;
    const f = join(dir, "data/structures.geojson");
    const gj = JSON.parse(readFileSync(f, "utf8"));
    for (const ft of gj.features) ft.properties.surveyed = dates[ft.properties.ref] ?? fallback;
    writeFileSync(f, JSON.stringify(gj));
  });
}

test("a value repeated with a later date of its own is closed and opened again, and a pin follows it", async () => {
  const db = await fresh("iv_newer");
  await syncPacks(db.sql, [CORE, surveyed("1.0.1", {})]);
  const find = () => db.sql`SELECT c.id, c.as_of::text AS as_of, c.asserted_seq::text AS opened,
      EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id) AS closed
    FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'built.year' ORDER BY c.created_at`;
  const [first] = await find();
  expect(first!.as_of).toBe("2020-05-01");
  const [other] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-101' AND c.key = 'built.year'`;
  const [ent] = await db.sql`SELECT id FROM entities WHERE stable_key = 'TV-100'`;
  await db.sql`INSERT INTO resolution_pins (entity_id, key, claim_id, reason) VALUES (${ent!.id}, 'built.year', ${first!.id}, 'test')`;
  const before = await rowCounts(db);

  // The survey of TV-100 alone is newer: only its facts and its outline are opened again.
  await syncPacks(db.sql, [CORE, surveyed("1.0.2", { "TV-100": "2021-06-01" })]);
  const rows = await find();
  expect(rows.map((r) => [r.as_of, r.closed])).toEqual([
    ["2020-05-01", true],
    ["2021-06-01", false],
  ]);
  const [pin] =
    await db.sql`SELECT claim_id FROM resolution_pins WHERE entity_id = ${ent!.id} AND key = 'built.year'`;
  expect(pin!.claim_id).toBe(rows[1]!.id);
  const after = await rowCounts(db);
  expect(after.geometry).toBe(before.geometry + 1);
  expect(after.geometry_retractions).toBe(1);
  const [still] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-101' AND c.key = 'built.year'`;
  expect(still!.n).toBe(other!.n);

  // The same dates again write nothing.
  await syncPacks(db.sql, [CORE, surveyed("1.0.3", { "TV-100": "2021-06-01" })]);
  expect(await rowCounts(db)).toEqual(after);
  // An older date than the one held never reopens anything.
  await syncPacks(db.sql, [CORE, surveyed("1.0.4", { "TV-100": "2019-01-01" })]);
  expect(await rowCounts(db)).toEqual(after);
});

test("a date set for the whole layer never reopens a fact, and a version that says unknown changes no fact and is not shown", async () => {
  const db = await fresh("iv_layerwide");
  await syncPacks(db.sql, [CORE, TV]);
  const before = await rowCounts(db);
  await syncPacks(db.sql, [
    CORE,
    bumped("1.0.1", (_d, m) => {
      (m.layers as Record<string, unknown>[])[0]!.true_date = { fixed: "2005-01-01" };
    }),
  ]);
  expect(await rowCounts(db)).toEqual(before);

  await syncPacks(db.sql, [
    CORE,
    bumped("1.0.2", (_d, m) => {
      (m.layers as Record<string, unknown>[])[0]!.true_date = { unknown: true };
    }),
  ]);
  expect(await rowCounts(db)).toEqual(before);
  const events = await db.sql`SELECT title, visible FROM world_events WHERE town_id = ${TOWN} ORDER BY seq`;
  expect(events.find((e) => e.title === "zz-testville 1.0.2")!.visible).toBe(false);
  expect(events.find((e) => e.title === "zz-testville 1.0.1")!.visible).toBe(true);
});

test("a date stored by a version that declares none reads as unknown, and nothing stored is rewritten", async () => {
  const db = await fresh("iv_oldedit");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  // Testville declares a fixed day, so its outlines are known to be older than the homes built after it.
  expect(await currencyCheck(db.sql, TOWN)).toBeGreaterThan(0);
  const [stored] = await db.sql`SELECT count(*)::int AS n FROM geometry_claims WHERE as_of IS NOT NULL`;
  expect(stored!.n).toBeGreaterThan(0);

  // The same rows, now read as written by a version that declares no true date (an edit or load day).
  await db.sql`UPDATE pack_versions SET manifest = jsonb_set(manifest, '{layers}',
    (SELECT jsonb_agg(l - 'true_date' - 'geometry_as_of') FROM jsonb_array_elements(manifest->'layers') AS l))
    WHERE CASE WHEN jsonb_typeof(manifest->'layers') = 'array' THEN jsonb_array_length(manifest->'layers') > 0 ELSE false END`;
  expect(await currencyCheck(db.sql, TOWN)).toBe(0);
  const [kept] = await db.sql`SELECT count(*)::int AS n FROM geometry_claims WHERE as_of IS NOT NULL`;
  expect(kept!.n).toBe(stored!.n);
});

test("a finished house whose outline is older than the house is flagged and keeps that outline", async () => {
  const db = await fresh("iv_finished");
  await syncPacks(db.sql, [CORE, TV]);
  await resolveTown(db.sql, TOWN);
  expect(await currencyCheck(db.sql, TOWN)).toBeGreaterThan(0);
  const [one] = await db.sql`SELECT entity_id, role, geometry_claim_id FROM resolved_geometry
    WHERE flags ->> 'why' = 'before_built' LIMIT 1`;
  // The house now has an approved description, and its flag is cleared, so the check must write it again.
  const [run] =
    await db.sql`SELECT resolve_run_id, claim_id FROM resolved WHERE entity_id = ${one!.entity_id} LIMIT 1`;
  await db.sql`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, resolve_run_id)
    VALUES (${one!.entity_id}, 'house.description', ${run!.claim_id}, '{"approved": true}'::jsonb, 'recorded', 'high', ${run!.resolve_run_id})`;
  await db.sql`UPDATE resolved_geometry SET flags = NULL WHERE entity_id = ${one!.entity_id} AND role = ${one!.role}`;
  expect(await currencyCheck(db.sql, TOWN)).toBeGreaterThan(0);
  const [after] = await db.sql`SELECT flags ->> 'why' AS why, geometry_claim_id FROM resolved_geometry
    WHERE entity_id = ${one!.entity_id} AND role = ${one!.role}`;
  expect(after!.why).toBe("before_built");
  expect(after!.geometry_claim_id).toBe(one!.geometry_claim_id);
});
