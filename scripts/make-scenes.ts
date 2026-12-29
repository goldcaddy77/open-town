// Turns tests/fixtures/scenes/<name>/ into a static release the site draws at /scenes/<name>:
// dist/scenes/index.json and dist/scenes/<name>/scene.json (houses, fixed cameras, snapshot).
//   bun scripts/make-scenes.ts [outDir]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sceneCameras, snapshotScene } from "../engine/src/scene";
import { loadScene, sceneNames } from "../engine/test/scenes";

export function makeScenes(out: string): string[] {
  const names = sceneNames();
  for (const name of names) {
    const { spec, houses } = loadScene(name);
    const snapshot = snapshotScene(houses);
    const body = {
      name,
      title: spec.title,
      houses: houses.map((h) => ({ id: h.id, box: h.box, placed: h.placed, house: h.house })),
      cameras: sceneCameras(snapshot.bounds.min, snapshot.bounds.max),
      snapshot,
    };
    mkdirSync(join(out, name), { recursive: true });
    writeFileSync(join(out, name, "scene.json"), `${JSON.stringify(body)}\n`);
  }
  writeFileSync(join(out, "index.json"), `${JSON.stringify({ scenes: names })}\n`);
  return names;
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(import.meta.dir, "../dist/scenes");
  console.log(`${makeScenes(out).length} scenes written to ${out}`);
}
