// The slices a recipe cuts its long loops into: each must hand over the same result as the one long loop, in steps no
// bigger than the limit, and say how much each step did.
import { describe, expect, test } from "bun:test";
import * as THREE from "three";
import { geometrySteps, inSlices, LAYER_MERGE_STEP_MAX, MERGE_SLICE_TRIANGLES } from "../src/recipes/slices";
import { TreeLevels } from "../src/recipes/tree";

const drain = <T>(it: Generator<{ name: string; units: number }, T>) => {
  const steps: { name: string; units: number }[] = [];
  for (let r = it.next(); ; r = it.next()) {
    if (r.done) return { steps, value: r.value };
    steps.push(r.value);
  }
};

describe("inSlices", () => {
  test.each([
    ["nothing", 0, []],
    ["one", 1, [1]],
    ["exactly one slice", 4, [4]],
    ["one past the slice", 5, [4, 1]],
    ["many", 10, [4, 4, 2]],
  ])("a list of %s is cut into slices that add up to it", (_name, length, units) => {
    const seen: number[] = [];
    const { steps } = drain(
      inSlices(
        "x",
        Array.from({ length }, (_, k) => k),
        4,
        (k) => void seen.push(k),
      ),
    );
    expect(steps.map((s) => s.units)).toEqual(units);
    expect(seen).toEqual(Array.from({ length }, (_, k) => k));
  });
  test("a weighted item is counted by its weight, and the item that crosses the slice is the overshoot", () => {
    const { steps } = drain(
      inSlices(
        "t",
        [3, 3, 3, 10, 1],
        5,
        () => {},
        (w) => w,
      ),
    );
    expect(steps.map((s) => s.units)).toEqual([6, 13, 1]);
  });
});

describe("geometrySteps", () => {
  const triangles = (n: number, seed = 7) => {
    let x = seed;
    const next = () => ((x = (x * 16807) % 2147483647) / 2147483647) * 20 - 10;
    // Every 7th triangle is degenerate (three equal points): its normal is zero, as three makes it.
    return Array.from({ length: n * 9 }, (_, k) => (Math.floor(k / 9) % 7 === 6 ? (k % 3) + 1 : next()));
  };

  test.each([
    ["no triangle", 0],
    ["one", 1],
    ["exactly one slice", MERGE_SLICE_TRIANGLES],
    ["one past the slice", MERGE_SLICE_TRIANGLES + 1],
    ["three slices", MERGE_SLICE_TRIANGLES * 2 + 5],
  ])("%s: the same normals, bounds and attributes as the whole geometry made at once, in slices under the limit", (_name, n) => {
    const pos = triangles(n);
    const uv = pos.slice(0, n * 6);
    const { steps, value: made } = drain(
      geometrySteps(
        { position: { values: pos, size: 3 }, uv: { values: uv, size: 2 }, color: { values: 1, size: 3 } },
        n,
        "sphere",
      ),
    );
    const whole = new THREE.BufferGeometry();
    whole.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    whole.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    whole.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(1), 3));
    whole.computeVertexNormals();
    whole.computeBoundingSphere();
    for (const name of ["position", "uv", "color", "normal"])
      expect(Array.from(made.getAttribute(name).array)).toEqual(Array.from(whole.getAttribute(name).array));
    expect(Object.keys(made.attributes)).toEqual(Object.keys(whole.attributes));
    if (n) {
      expect(made.boundingSphere!.center.toArray()).toEqual(whole.boundingSphere!.center.toArray());
      expect(made.boundingSphere!.radius).toBe(whole.boundingSphere!.radius);
      expect(made.boundingBox).toBeNull();
    }
    expect(steps.every((s) => s.name === "layer merge" && s.units <= MERGE_SLICE_TRIANGLES)).toBe(true);
    expect(MERGE_SLICE_TRIANGLES).toBeLessThanOrEqual(LAYER_MERGE_STEP_MAX);
    // Filling, lighting and the two passes over the bounds each see every triangle once.
    expect(steps.reduce((sum, s) => sum + s.units, 0)).toBe(n * (n ? 4 : 0));
  });
});

describe("a layer of trees placed in slices", () => {
  test("every level holds the same trees in the same places as when it is placed in one go", () => {
    const build = () => {
      const spots = Array.from({ length: 11 }, (_, k) => [k * 3, 0] as [number, number]);
      const layer = new TreeLevels(spots, false);
      const every = spots.map((_, k) => k);
      const matrices = every.map((k) => new THREE.Matrix4().makeTranslation(k, 1, 2));
      const colors = every.map((k) => new THREE.Color(k / 20, 0, 0));
      for (const tier of [0, 1, 2] as const) {
        const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 11);
        mesh.setColorAt(0, colors[0]!);
        layer.addMesh(mesh, every, matrices, tier, (i) => i, colors);
      }
      return layer;
    };
    const [whole, cut] = [build(), build()];
    whole.partition(null);
    const { steps } = drain(cut.partitionSteps(4));
    // Only the far level holds trees when nothing is near: its 11 trees are placed 4, 4 and 3 at a time.
    expect(steps.map((s) => s.units)).toEqual([4, 4, 3]);
    const meshes = (l: THREE.Object3D) => l.children as THREE.InstancedMesh[];
    for (const [k, m] of meshes(cut).entries()) {
      const w = meshes(whole)[k]!;
      expect(m.count).toBe(w.count);
      expect(m.visible).toBe(w.visible);
      expect(Array.from(m.instanceMatrix.array)).toEqual(Array.from(w.instanceMatrix.array));
      expect(Array.from(m.instanceColor!.array)).toEqual(Array.from(w.instanceColor!.array));
    }
    expect(cut.tierOf(3)).toBe(2);
  });
});
