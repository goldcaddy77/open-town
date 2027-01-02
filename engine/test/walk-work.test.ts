// The scripted walk: the ground is walked along a fixed route, and no single step may do more than a budget of
// work. Work is counted in triangles made, healed and joined, never in milliseconds, so a slow machine and a fast
// one agree and the check runs on every change. The timed walk of the real town is `scripts/walk-smoothness.ts`.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { Terrain } from "../src/terrain";

/** The most triangles one walking step (two metres of route) may make, heal and join together, with the far pieces built after it. */
const STEP_WORK_TRIANGLES = 7000;
/** The most triangles one uninterrupted slice (what runs between two frames) may do. */
const SLICE_WORK_TRIANGLES = 4000;

const walkRoute = () => {
  const ground = new Ground({ base: (e, n) => 3 * Math.sin(e / 40) * Math.cos(n / 55) });
  const drawn: THREE.Mesh[] = [];
  const mat = new THREE.MeshBasicMaterial();
  const t = new Terrain(new THREE.Scene(), ground, [-1024, -1024], [1024, 1024], mat, mat, [], null, drawn);
  t.update(0, 0, true, 120);
  while (t.pending()) t.buildWaiting(0, [0, 0]);
  const total = () => t.work.madeTriangles + t.work.healedTriangles + t.work.joinedTriangles;
  const perStep: number[] = [];
  const perSlice: number[] = [];
  const joinedBefore = t.work.joinedTriangles;
  // Two hundred metres east at a walking pace of two metres a step, as the viewer steps the ground each frame: no
  // near limit, then the far pieces built after it (`buildWaiting` joins the whole set when the last is made).
  for (let e = 2; e <= 200; e += 2) {
    const before = total();
    const run = t.steps(e, 0);
    if (run) {
      let from = total();
      for (let r = run.next(); ; r = run.next()) {
        perSlice.push(total() - from);
        from = total();
        if (r.done) break;
      }
    }
    if (t.pending()) {
      const from = total();
      t.buildWaiting(4, [e, 0]);
      perSlice.push(total() - from);
    }
    perStep.push(total() - before);
  }
  return { perStep, perSlice, joined: t.work.joinedTriangles - joinedBefore };
};

test("no step or slice of a fixed walk does more than the work budget, so no frame freezes on the ground", () => {
  const { perStep, perSlice, joined } = walkRoute();
  // The walk has to heal and join the ground as the viewer's does, or a budget over little would always pass.
  expect(joined).toBeGreaterThan(0);
  const worst = Math.max(...perStep);
  expect(
    worst,
    `A walking step did ${worst} triangles of work; the budget is ${STEP_WORK_TRIANGLES}. Slice it, or spread it over more steps.`,
  ).toBeLessThanOrEqual(STEP_WORK_TRIANGLES);
  const slice = Math.max(...perSlice);
  expect(
    slice,
    `A slice did ${slice} triangles between two frames; the budget is ${SLICE_WORK_TRIANGLES}.`,
  ).toBeLessThanOrEqual(SLICE_WORK_TRIANGLES);
}, 60_000);
