// A corrected roof edge moves the home's windows and the service line's wall end; a correction stated `estimated`
// moves none of them. On the invented town, with a pole and a correction pack written here. Needs a database
// (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
const EAVE = "height.eave_elevation_m";
const TOWN_EAVE = 24.99;
const CORRECTED_EAVE = 26.5;
let dir: string;
let polePack: string;

/** One pole a few metres from the first house, and nothing else in its layer. */
function writePolePack(root: string): string {
  const pack = join(root, "zz-pole");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), pack, { recursive: true });
  writeFileSync(
    join(pack, "data/poles.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { id: "P1" },
          geometry: { type: "Point", coordinates: [174.77883, -41.29042] },
        },
      ],
    }),
  );
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-pole",
      title: "One pole (invented)",
      sources: [
        {
          key: "poles",
          connector: "geojson-file",
          path: "data/poles.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
      ],
      attributes: [],
      layers: [
        {
          key: "poles",
          title: "poles",
          entity_kind: "pole",
          geometry: "point",
          from: "poles",
          id: "id",
          fields: {},
          method: "recorded",
          render: { recipe: "pole", model: "kit:pole", default_height_m: 9 },
          inspect: { title: "pole", rows: [] },
        },
      ],
      settings: { "estimate.wires": { max_gap_m: 30 } },
    }),
  );
  return pack;
}

/** A later correction of the first house's eave, stated with the given method. */
function writeCorrection(root: string, stated: string): string {
  const pack = join(root, `zz-eave-${stated}`);
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), pack, { recursive: true });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: `zz-eave-${stated}`,
      version: "1.0.0",
      kind: "corrections",
      title: "A corrected eave (invented)",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: EAVE,
          value: CORRECTED_EAVE,
          method: stated,
          confidence: "high",
          as_of: "2026-06-01",
        },
      ],
    }),
  );
  return pack;
}

beforeAll(() => {
  if (!hasDb) return;
  dir = mkdtempSync(join(tmpdir(), "opentown-corrected-eave-"));
  polePack = writePolePack(dir);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The settled eave, the composed house and the service line's wall end for the first house, as resolved. */
async function resolved(stated: string | null) {
  const db: TestDb = await freshDatabase(`corrected_eave_${stated ?? "none"}`);
  try {
    await syncPacks(db.sql, [
      join(ROOT, "packs/core"),
      join(ROOT, "packs/street-keys"),
      join(ROOT, "packs/house-keys"),
      join(ROOT, "tests/fixtures/packs"),
      polePack,
      ...(stated ? [writeCorrection(dir, stated)] : []),
    ]);
    await resolveTown(db.sql, TOWN);
    const value = async <T>(kind: string, key: string, what: string) => {
      const [r] = await db.sql<
        { value: T }[]
      >`SELECT r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
        WHERE e.town_id = ${TOWN} AND e.kind = ${kind} AND e.stable_key = ${key} AND r.key = ${what}`;
      return r?.value;
    };
    const spans = await value<Record<string, { to_h_m: number }>>("pole", "P1", "wire.spans");
    return {
      eave: await value<number>("building", "TV-100", EAVE),
      house: JSON.stringify(await value("building", "TV-100", "house")),
      wireEndM: spans?.["building:TV-100:service_drop"]?.to_h_m,
    };
  } finally {
    await db.drop();
  }
}

test.skipIf(!hasDb)(
  "a correction stated measured moves the settled eave, the house's windows and the wire's wall end; one stated estimated moves none",
  async () => {
    const town = await resolved(null);
    expect(town.eave).toBe(TOWN_EAVE);
    expect(town.house).not.toBe("undefined");
    expect(typeof town.wireEndM).toBe("number");

    const measured = await resolved("measured");
    expect(measured.eave).toBe(CORRECTED_EAVE);
    expect(measured.house).not.toBe(town.house);
    expect(measured.wireEndM).toBeGreaterThan(town.wireEndM!);

    const estimated = await resolved("estimated");
    expect(estimated.eave).toBe(TOWN_EAVE);
    expect(estimated.house).toBe(town.house);
    expect(estimated.wireEndM).toBe(town.wireEndM!);
  },
  180_000,
);
