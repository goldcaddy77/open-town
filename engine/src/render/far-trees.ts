// A tree seen from afar, drawn the one way everywhere: a picture of the same tree the near model grows, on one card and a
// trunk strip (4 triangles), turned to the walker by the shader in `crown-views.ts`. The street's trees, the streamed
// town's squares and the background past the area all make their far trees here, so a tree has one look at any
// distance and nothing past the near ones is built as a lump, a cone or a ring of sides.
import * as THREE from "three";
import {
  CROWN_FORMS,
  type CrownSheet,
  crownSheet,
  crownTint,
  farTreeGeometry,
  SHEET_UNIT_PER_RADIUS,
} from "../recipes/crown-sheet";
import { drawAsCrownViews } from "./crown-views";
import { withSeqFilter } from "./shared";

/** One tree to draw as a picture, in the frame of the mesh that holds it (x east, y up, z minus north). */
export interface FarTree {
  /** Where its trunk meets the land. */
  at: readonly [number, number, number];
  crownBaseM: number;
  heightM: number;
  spreadM: number;
  /** A number taken from the tree's id: its turn and its tint. */
  seed: number;
  /** Index into `CROWN_FORMS`. */
  form: number;
  /** False for a tree not in leaf: only its trunk strip is drawn. */
  leafy: boolean;
}

const UP = new THREE.Vector3(0, 1, 0);
const CONIFER = CROWN_FORMS.indexOf("Conifer");

/** How far the tree's picture is turned about its trunk, so neighbours of one kind do not all face one way. */
export const turnOfSeed = (seed: number): number => (seed % 6283) / 1000;

/** The card's matrix: at the middle of the crown, turned as the near tree is (see `SHEET_UNIT_PER_RADIUS`). */
export function farTreeMatrix(t: FarTree): THREE.Matrix4 {
  const tall = (t.heightM - t.crownBaseM) / 2;
  const wide = (t.spreadM / 2) * SHEET_UNIT_PER_RADIUS;
  return new THREE.Matrix4().compose(
    new THREE.Vector3(t.at[0], t.at[1] + t.crownBaseM + tall, t.at[2]),
    new THREE.Quaternion().setFromAxisAngle(UP, turnOfSeed(t.seed)),
    new THREE.Vector3(wide, tall, wide),
  );
}

/** Where the trunk strip ends, in the card's own units (the shader's `crownRoot`): the ground, below the card's middle. */
export const farTreeRoot = (t: FarTree): number => {
  const tall = (t.heightM - t.crownBaseM) / 2;
  return -(t.crownBaseM + tall) / tall;
};

/** A tree's leaf tint: Open Cambridge's hue from its seed, a deep green for a conifer. */
export const farTreeTint = (t: FarTree): THREE.Color => crownTint(t.seed, t.form === CONIFER);

const half = new THREE.Vector3();

/**
 * A tap on a far tree: each card is turned to the walker by the shader, so the raw card cannot be hit from the side.
 * Each is taken for the ellipsoid of its crown (as wide as the crown across, as tall as the crown), hit from any side.
 */
export function crownRaycast(
  this: THREE.InstancedMesh,
  raycaster: THREE.Raycaster,
  hits: THREE.Intersection[],
): void {
  if (!this.count) return;
  const inverse = new THREE.Matrix4().copy(this.matrixWorld).invert();
  const ray = raycaster.ray.clone().applyMatrix4(inverse);
  const m = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const o = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let n = 0; n < this.count; n++) {
    this.getMatrixAt(n, m);
    m.decompose(at, turn, scale);
    half.set(scale.x / SHEET_UNIT_PER_RADIUS, scale.y, scale.z / SHEET_UNIT_PER_RADIUS);
    o.copy(ray.origin).sub(at).divide(half);
    d.copy(ray.direction).divide(half);
    const a = d.dot(d);
    const b = o.dot(d);
    const disc = b * b - a * (o.dot(o) - 1);
    if (disc < 0) continue;
    const root = Math.sqrt(disc);
    let t = (-b - root) / a;
    if (t < 0) t = (-b + root) / a;
    if (t < 0) continue;
    const point = ray.at(t, new THREE.Vector3()).applyMatrix4(this.matrixWorld);
    const distance = raycaster.ray.origin.distanceTo(point);
    if (distance < raycaster.near || distance > raycaster.far) continue;
    hits.push({ distance, point, object: this, instanceId: n });
  }
  hits.sort((x, y) => x.distance - y.distance);
}

/** The material every far tree is drawn with: the fallback sprays until the crown sheet arrives. */
export function farTreeMaterial(sheet: CrownSheet = crownSheet()): THREE.Material {
  const material = withSeqFilter(farTreeGeometry().leaf);
  drawAsCrownViews(material as THREE.MeshLambertMaterial, sheet);
  return material;
}

/** The geometry of one far tree: the card and its trunk strip, with a bare tree keeping the strip alone. */
export function farTreeShape(leafy: boolean): THREE.BufferGeometry {
  const { crown } = farTreeGeometry();
  if (leafy) return crown;
  // A bare tree keeps only its trunk strip, the first two triangles.
  crown.setIndex(Array.from(crown.index!.array).slice(0, 6));
  return crown;
}

/**
 * Every tree of `trees` as one instanced mesh: one draw, 4 triangles a tree. Null when there are none. The mesh holds
 * leafy and bare trees alike (a bare tree's card is cut away in the shader's alpha, so it is built apart: pass one
 * kind at a time).
 */
export function farTreeMesh(
  trees: readonly FarTree[],
  leafy: boolean,
  material: THREE.Material = farTreeMaterial(),
): THREE.InstancedMesh | null {
  if (!trees.length) return null;
  const geometry = farTreeShape(leafy);
  const root = new THREE.InstancedBufferAttribute(new Float32Array(trees.length), 1);
  const kind = new THREE.InstancedBufferAttribute(new Float32Array(trees.length), 1);
  geometry.setAttribute("crownRoot", root);
  geometry.setAttribute("crownType", kind);
  const mesh = new THREE.InstancedMesh(geometry, material, trees.length);
  trees.forEach((t, n) => {
    mesh.setMatrixAt(n, farTreeMatrix(t));
    mesh.setColorAt(n, farTreeTint(t));
    root.setX(n, farTreeRoot(t));
    kind.setX(n, t.form);
  });
  mesh.castShadow = false;
  mesh.raycast = crownRaycast;
  // The shader lays the card out from the trunk's ground point to the top of the card, across its width: the bounds say so.
  mesh.computeBoundingBox = () => {
    const box = (mesh.boundingBox ??= new THREE.Box3()).makeEmpty();
    const m = new THREE.Matrix4();
    const at = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    for (let n = 0; n < mesh.count; n++) {
      mesh.getMatrixAt(n, m);
      m.decompose(at, turn, scale);
      const reach = 1.29 * scale.x;
      box.expandByPoint(new THREE.Vector3(at.x - reach, at.y + root.getX(n) * scale.y, at.z - reach));
      box.expandByPoint(new THREE.Vector3(at.x + reach, at.y + 1.29 * scale.y, at.z + reach));
    }
  };
  mesh.computeBoundingSphere = () => {
    mesh.computeBoundingBox();
    mesh.boundingSphere ??= new THREE.Sphere();
    mesh.boundingBox!.getBoundingSphere(mesh.boundingSphere);
  };
  return mesh;
}

/** Splits trees into the leafy ones and the bare ones, each drawn by its own mesh. */
export function farTreeMeshes(
  trees: readonly FarTree[],
  material: THREE.Material = farTreeMaterial(),
): THREE.InstancedMesh[] {
  return [true, false]
    .map((leafy) =>
      farTreeMesh(
        trees.filter((t) => t.leafy === leafy),
        leafy,
        material,
      ),
    )
    .filter((m): m is THREE.InstancedMesh => m !== null);
}
