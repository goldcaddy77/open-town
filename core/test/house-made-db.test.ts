// A house made from data is published as a finished model, in the order: approved description, finished file,
// estimate. Needs a database (the pull request's check has one).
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
const CORNER: [number, number] = [174.7795638, -41.2906608];
let db: TestDb | undefined;
let dir: string | undefined;
afterEach(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  db = dir = undefined;
}, 60_000);

const fixture = (f: string) => JSON.parse(readFileSync(join(ROOT, "tests/fixtures/houses", f), "utf8"));
const glb = Buffer.from(
  glbOf([{ finish: "wall", pos: [-2, 0, 0, 2, 0, 0, 2, 3, 0], nor: [0, 0, 1] }]),
).toString("base64");
const finished = {
  v: 1,
  at: CORNER,
  front_bearing_deg: 0,
  finishes: { wall: { color: "#aabbcc", title: "Wall", method: "observed_photo" } },
  glb,
};

/** Publishes the invented town with these claims on one building, and returns what its chunk holds. */
async function publish(claims: { key: string; value: unknown; method: string }[]) {
  db = await freshDatabase("house_made");
  dir = mkdtempSync(join(tmpdir(), "opentown-made-"));
  const pack = join(dir, "zz-made");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), pack, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-made",
      title: "A made house (invented)",
      entities: [],
      claims: claims.map((c) => ({ entity: { kind: "building", stable_key: "TV-115" }, ...c })),
    }),
  );
  await syncPacks(db.sql, [...PACKS, pack]);
  await resolveTown(db.sql, TOWN);
  const { manifestUrl } = await publishTown(db.sql, TOWN, localStore(join(dir, "out")));
  const read = (url: string) => JSON.parse(readFileSync(join(dir!, "out/data", url), "utf8"));
  const m = ReleaseManifest.parse(read(manifestUrl));
  const features = m.chunks
    .flatMap((c) => Object.values(c.layers))
    .flatMap((l) => (read(l.url) as Chunk).features);
  const found = features.find((f) => f.properties._id && f.properties["house.model"]);
  return { read, features, model: found && HouseModel.parse(found.properties["house.model"]) };
}

const plan = { key: "house.plan", value: fixture("plan-cottage.json"), method: "derived" };
const description = (approved: boolean) => ({
  key: "house.description",
  value: { v: 1, at: CORNER, front_bearing_deg: 0, approved, description: fixture("desc-cottage.json") },
  method: "derived",
});
const model = { key: "house.model", value: finished, method: "observed_photo" };

test("an approved description is published as a finished model, and its source is not published", async () => {
  const { features, model: made } = await publish([plan, description(true)]);
  expect(made!.finishes.wall).toMatchObject({ method: "derived" });
  expect(Object.keys(made!.finishes)).toContain("roof");
  const text = JSON.stringify(features);
  expect(text).not.toContain("house.plan");
  expect(text).not.toContain("house.description");
}, 120_000);

test("a description that is not approved leaves a finished file alone", async () => {
  const { read, model: shown, features } = await publish([model, plan, description(false)]);
  expect(read(shown!.mesh.url)).toEqual({ glb });
  expect(JSON.stringify(features)).not.toContain("house.description");
}, 120_000);

test("an approved description replaces a finished file", async () => {
  const { read, model: shown } = await publish([model, plan, description(true)]);
  expect(read(shown!.mesh.url).glb).not.toBe(glb);
  expect(Object.keys(shown!.finishes)).toContain("roof");
}, 120_000);

test("a description that is not approved and has no finished file draws nothing of its own", async () => {
  const { model: shown } = await publish([plan, description(false)]);
  expect(shown).toBeUndefined();
}, 120_000);

test("an approved description whose plan cannot be drawn stops the release, naming the building", async () => {
  const bad = fixture("plan-cottage.json");
  bad.openings[1].w = 20;
  await expect(publish([{ ...plan, value: bad }, description(true)])).rejects.toThrow(
    /house.description of .*does not fit/,
  );
}, 120_000);
