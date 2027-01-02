// The way a recipe gives the page a turn inside a long loop: its work is cut into slices, and after each slice the
// recipe yields what the slice handled, in the unit its name says. The street's build reports each to the ledger.
import * as THREE from "three";
import type { RecipeStep } from "./types";

/** The most triangles a step of a loop over a layer's triangles handles (a shell, a wall band, a tile). */
export const LAYER_TRIANGLES_STEP_MAX = 2000;
/** The most instances (a tree's or a post's matrix) a step of a loop over them handles. */
export const LAYER_INSTANCES_STEP_MAX = 256;
/** The most a step that makes a mesh handles: its triangles, or the instances of an instanced mesh, which is allocated in one go. */
export const LAYER_MERGE_STEP_MAX = 20_000;
/** How many triangles of a mesh's buffers are filled, or lit, in one slice: under half of what the step may hold. */
export const MERGE_SLICE_TRIANGLES = 4000;
/** How many instances one slice of matrices holds: half of what the step may hold. */
export const INSTANCE_SLICE = LAYER_INSTANCES_STEP_MAX / 2;
/** How many triangles a loop over shells takes before it gives the page a turn: the house that crosses it is the overshoot. */
export const TRIANGLE_SLICE = LAYER_TRIANGLES_STEP_MAX / 2;

/**
 * Runs `one` for each of `list`, yielding once the items handled weigh `size` (and after the last): how much they
 * weigh, in the unit `name` says. An item weighs 1 unless `weight` says; the one that crosses `size` is the overshoot.
 */
export function* inSlices<T>(
  name: string,
  list: readonly T[],
  size: number,
  one: (item: T, index: number) => void,
  weight: (item: T) => number = () => 1,
): Generator<RecipeStep, void> {
  let units = 0;
  for (const [i, item] of list.entries()) {
    one(item, i);
    units += weight(item);
    if (units >= size || i === list.length - 1) {
      yield { name, units };
      units = 0;
    }
  }
}

/** A mesh attribute: its values (or one value to repeat) and how many numbers a vertex has. */
export type Attribute = { values: ArrayLike<number> | number; size: number };

/**
 * A non-indexed triangle geometry from the attributes the caller lists, with the normals `computeVertexNormals` would
 * give it, filled and lit a slice of triangles at a time. Yields the triangles of each slice as "layer merge".
 */
export function* geometrySteps(
  attributes: Record<string, Attribute>,
  triangles: number,
  /** The bounds to keep, found a slice at a time as `computeBoundingBox` and `computeBoundingSphere` find them. */
  bounds?: "box" | "sphere",
): Generator<RecipeStep, THREE.BufferGeometry> {
  const g = new THREE.BufferGeometry();
  const filled: [string, Float32Array, Attribute][] = Object.entries(attributes).map(([name, a]) => [
    name,
    new Float32Array(triangles * 3 * a.size),
    a,
  ]);
  for (let t = 0; t < triangles; t += MERGE_SLICE_TRIANGLES) {
    const count = Math.min(MERGE_SLICE_TRIANGLES, triangles - t);
    for (const [, into, a] of filled) {
      const [from, to] = [t * 3 * a.size, (t + count) * 3 * a.size];
      if (typeof a.values === "number") into.fill(a.values, from, to);
      else for (let i = from; i < to; i++) into[i] = a.values[i]!;
    }
    yield { name: "layer merge", units: count };
  }
  for (const [name, into, a] of filled) g.setAttribute(name, new THREE.Float32BufferAttribute(into, a.size));
  const position = filled.find(([name]) => name === "position")![1];
  const normal = new Float32Array(position.length);
  const [pa, pb, pc, cb, ab] = [0, 1, 2, 3, 4].map(() => new THREE.Vector3());
  // A vertex belongs to one triangle, so its normal is that triangle's face normal, as `computeVertexNormals` makes it.
  for (let t = 0; t < triangles; t += MERGE_SLICE_TRIANGLES) {
    const end = Math.min(triangles, t + MERGE_SLICE_TRIANGLES);
    for (let i = t * 9; i < end * 9; i += 9) {
      pa!.fromArray(position, i);
      pb!.fromArray(position, i + 3);
      pc!.fromArray(position, i + 6);
      cb!.subVectors(pc!, pb!);
      ab!.subVectors(pa!, pb!);
      cb!.cross(ab!);
      for (let v = 0; v < 3; v++) cb!.toArray(normal, i + v * 3);
    }
    for (let i = t * 9; i < end * 9; i += 3) cb!.fromArray(normal, i).normalize().toArray(normal, i);
    yield { name: "layer merge", units: end - t };
  }
  g.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  if (bounds && triangles) {
    const box = new THREE.Box3();
    const at = pa!;
    for (let t = 0; t < triangles; t += MERGE_SLICE_TRIANGLES) {
      const end = Math.min(triangles, t + MERGE_SLICE_TRIANGLES);
      for (let i = t * 9; i < end * 9; i += 3) box.expandByPoint(at.fromArray(position, i));
      yield { name: "layer merge", units: end - t };
    }
    g.boundingBox = box;
    if (bounds === "sphere") {
      const centre = box.getCenter(new THREE.Vector3());
      let radiusSq = 0;
      for (let t = 0; t < triangles; t += MERGE_SLICE_TRIANGLES) {
        const end = Math.min(triangles, t + MERGE_SLICE_TRIANGLES);
        for (let i = t * 9; i < end * 9; i += 3)
          radiusSq = Math.max(radiusSq, centre.distanceToSquared(at.fromArray(position, i)));
        yield { name: "layer merge", units: end - t };
      }
      g.boundingSphere = new THREE.Sphere(centre, Math.sqrt(radiusSq));
      // `computeBoundingSphere` keeps no box.
      g.boundingBox = null;
    }
  }
  return g;
}
