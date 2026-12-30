// A finished house model leaves the database as a file of its own: the chunk names it and stays small.
// Needs a database (the pull request's check has one).
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, HouseModel, ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { glbOf } from "../../tests/support/glb";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
let db: TestDb | undefined;
let dir: string | undefined;
afterEach(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  db = dir = undefined;
}, 60_000);

const glb = Buffer.from(
  glbOf([{ finish: "wall", pos: [-2, 0, 0, 2, 0, 0, 2, 3, 0], nor: [0, 0, 1] }]),
).toString("base64");

/** A corner of the building's outline in the invented town. */
const CORNER = [174.7795638, -41.2906608];

async function publish(finishes: object, at = CORNER) {
  db = await freshDatabase("house_model");
  dir = mkdtempSync(join(tmpdir(), "opentown-model-"));
  const pack = join(dir, "zz-models");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), pack, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  const value = { v: 1, at, front_bearing_deg: 0, finishes, glb };
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-models",
      title: "House models (invented)",
      entities: [],
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-115" },
          key: "house.model",
          value,
          method: "observed_photo",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, pack]);
  await resolveTown(db.sql, TOWN);
  return publishTown(db.sql, TOWN, localStore(join(dir, "out")));
}
const wall = { color: "#aabbcc", title: "Wall", method: "observed_photo" };

test("a model's mesh is published once, beside the chunk that names it", async () => {
  const { manifestUrl } = await publish({ wall });
  const read = (url: string) => JSON.parse(readFileSync(join(dir!, "out/data", url), "utf8"));
  const m = ReleaseManifest.parse(read(manifestUrl));
  const found = m.chunks
    .flatMap((c) => Object.values(c.layers))
    .flatMap((l) => (read(l.url) as Chunk).features)
    .filter((f) => f.properties["house.model"]);
  expect(found).toHaveLength(1);
  expect(JSON.stringify(found)).not.toContain(glb);
  const spec = HouseModel.parse(found[0]!.properties["house.model"]);
  expect(spec.finishes.wall).toMatchObject({ pattern: "plain", title: "Wall" });
  expect(read(spec.mesh.url)).toEqual({ glb });
}, 60_000);

test("a model that names a finish it does not describe stops the release", async () => {
  await expect(publish({ roof: wall })).rejects.toThrow("no known finish: wall");
}, 60_000);

test("a model that stands away from its building stops the release", async () => {
  await expect(publish({ wall }, [CORNER[1]!, CORNER[0]!])).rejects.toThrow("m from the building's outline");
}, 60_000);
