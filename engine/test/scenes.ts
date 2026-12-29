// Loads a scene from tests/fixtures/scenes/<name>/ (a scene.json and the House files it names),
// builds it, and writes or compares its geometry snapshot (snapshot.json beside it).
// A missing snapshot fails; UPDATE_SNAPSHOTS=1 writes it.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { House } from "@opentown/contracts";
import { type SceneHouse, SceneSpec, type Snapshot, snapshotScene } from "../src/scene";

export const SCENES_DIR = join(import.meta.dir, "../../tests/fixtures/scenes");

export const sceneNames = (): string[] =>
  readdirSync(SCENES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

export interface LoadedScene {
  spec: SceneSpec;
  houses: SceneHouse[];
}

export function loadScene(name: string, dir = SCENES_DIR): LoadedScene {
  const root = join(dir, name);
  const spec = SceneSpec.parse(JSON.parse(readFileSync(join(root, "scene.json"), "utf8")));
  const houses = spec.houses.map((h) => ({
    id: h.id,
    house: House.parse(JSON.parse(readFileSync(join(root, h.file), "utf8"))),
    box: h.box,
    placed: { at: h.at, yaw_deg: h.yaw_deg },
  }));
  return { spec, houses };
}

const text = (s: Snapshot) => `${JSON.stringify(s, null, 1)}\n`;

/** The snapshot of a scene, and what the committed one says (null when there is none). */
export function checkSnapshot(
  name: string,
  dir = SCENES_DIR,
): { now: Snapshot; committed: Snapshot | null; wrote: boolean } {
  const now = snapshotScene(loadScene(name, dir).houses);
  const file = join(dir, name, "snapshot.json");
  if (process.env.UPDATE_SNAPSHOTS === "1") {
    writeFileSync(file, text(now));
    return { now, committed: now, wrote: true };
  }
  return { now, committed: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null, wrote: false };
}
