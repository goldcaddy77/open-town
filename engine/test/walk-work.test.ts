// The scripted walk: the ground is walked along a fixed route, and no single step may do more than a budget of
// work. Work is counted in triangles made, healed and joined, never in milliseconds, so a slow machine and a fast
// one agree and the check runs on every change. The timed walk of the real town is `scripts/walk-smoothness.ts`.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { Terrain } from "../src/terrain";

/** The most triangles one walking step (two metres of route) may make, heal and join together. */
const STEP_WORK_TRIANGLES = 2000;

const walkRoute = () => {
  const ground = new Ground({ base: (e, n) => 3 * Math.sin(e / 40) * Math.cos(n / 55) });
  const drawn: THREE.Mesh[] = [];
  const mat = new THREE.MeshBasicMaterial();
  const t = new Terrain(new THREE.Scene(), ground, [-1024, -1024], [1024, 1024], mat, mat, [], null, drawn);
  t.update(0, 0, true, 120);
  while (t.pending()) t.buildWaiting(0, [0, 0]);
  const total = () => t.work.madeTriangles + t.work.healedTriangles + t.work.joinedTriangles;
  const perStep: number[] = [];
  const yields: number[] = [];
  // Two hundred metres east at a walking pace of two metres a step, as the viewer steps the ground each frame.
  for (let e = 2; e <= 200; e += 2) {
    const before = total();
    const run = t.steps(e, 0, false, 120);
    let n = 0;
    if (run) for (let r = run.next(); !r.done; r = run.next()) n++;
    perStep.push(total() - before);
    yields.push(n);
    if (t.pending()) t.buildWaiting(0, [e, 0]);
  }
  return { perStep, yields };
};

test("no step of a fixed walk does more than the work budget, so no frame freezes on the ground", () => {
  const { perStep } = walkRoute();
  const worst = Math.max(...perStep);
  // The walk has to do real work, or a budget over nothing would always pass.
  expect(perStep.some((w) => w > 0)).toBe(true);
  expect(
    worst,
    `A walking step did ${worst} triangles of work; the budget is ${STEP_WORK_TRIANGLES}. Slice it, or spread it over more steps.`,
  ).toBeLessThanOrEqual(STEP_WORK_TRIANGLES);
}, 30_000);

test("a step gives the frame back between pieces: it stops more than once when it has work", () => {
  const { perStep, yields } = walkRoute();
  for (const [i, w] of perStep.entries())
    if (w > 0) expect(yields[i], `step ${i} did work and never gave the frame back`).toBeGreaterThan(0);
}, 30_000);
