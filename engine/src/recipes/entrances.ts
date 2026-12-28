// Front doors, their steps and the walks to the sidewalk, drawn from a building's `door.positions`,
// `door.style` and `front_walk.paths` values. Whether those are estimates or measured makes no
// difference here: the recipe draws whatever the fields hold. Everything is in metres, y up,
// z south, like the ribbon recipe.
import type { ChunkFeature, Projector } from "@opentown/contracts";
import * as THREE from "three";

const RAD = Math.PI / 180;
const TREAD_M = 0.28;

interface DoorValue {
  position: [number, number];
  bearing_deg: number;
  steps?: number;
  rise_m?: number;
}
interface WalkValue {
  path: [number, number][];
  width_m?: number;
  color?: string;
}
interface StyleValue {
  color?: string;
  width_m?: number;
  height_m?: number;
}

const isPoint = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const colour = (c: unknown, fallback: string) =>
  new THREE.Color(typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

/** Meshes for one building's doors and walks, with the owner index each triangle answers to. */
export function entranceMeshes(
  f: ChunkFeature,
  frame: Projector,
  owner: number,
): { mesh: THREE.Mesh; owner: number }[] {
  const p = f.properties;
  const doors = Array.isArray(p["door.positions"]) ? (p["door.positions"] as DoorValue[]) : [];
  const walks = Array.isArray(p["front_walk.paths"]) ? (p["front_walk.paths"] as WalkValue[]) : [];
  const style = (p["door.style"] ?? {}) as StyleValue;
  const local = (g: [number, number]): [number, number] => {
    const l = frame.toLocal(g[0], g[1], 0);
    return [l[0]!, l[1]!];
  };
  const out: { mesh: THREE.Mesh; owner: number }[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow: boolean) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    out.push({ mesh, owner });
    return mesh;
  };

  // Walks: a flat strip along each path, just above the ground.
  const pos: number[] = [];
  let walkColor = "#c9c9c4";
  for (const w of walks) {
    if (!Array.isArray(w.path)) continue;
    walkColor = typeof w.color === "string" ? w.color : walkColor;
    const half = (w.width_m ?? 1) / 2;
    const pts = w.path.filter(isPoint).map(local);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.01) continue;
      const nx = (-(b[1] - a[1]) / len) * half;
      const ny = ((b[0] - a[0]) / len) * half;
      const q = [
        [a[0] + nx, a[1] + ny],
        [b[0] + nx, b[1] + ny],
        [b[0] - nx, b[1] - ny],
        [a[0] - nx, a[1] - ny],
      ] as const;
      for (const k of [0, 1, 2, 0, 2, 3]) pos.push(q[k]![0], 0.04, -q[k]![1]);
    }
  }
  if (pos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    // Triangles wind either way depending on the run's direction; draw both faces.
    add(
      g,
      new THREE.MeshLambertMaterial({
        color: colour(walkColor, "#c9c9c4"),
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
      false,
    );
  }

  // Doors and their steps: boxes placed at the wall, turned to face the street.
  const doorMat = new THREE.MeshLambertMaterial({ color: colour(style.color, "#7a5a3c") });
  const stepMat = new THREE.MeshLambertMaterial({ color: colour(walkColor, "#c9c9c4") });
  const width = style.width_m ?? 1;
  const height = style.height_m ?? 2.1;
  for (const d of doors) {
    if (!isPoint(d.position) || !Number.isFinite(d.bearing_deg)) continue;
    const [e, n] = local(d.position);
    const b = d.bearing_deg * RAD;
    const steps = Math.max(0, Math.floor(d.steps ?? 0));
    const rise = d.rise_m ?? 0;
    const place = (mesh: THREE.Mesh, out_m: number, y: number) => {
      mesh.position.set(e + Math.sin(b) * out_m, y, -(n + Math.cos(b) * out_m));
      mesh.rotation.y = -b;
    };
    place(add(new THREE.BoxGeometry(width, height, 0.08), doorMat, false), 0.04, rise + height / 2);
    for (let j = 1; j <= steps; j++) {
      const top = (rise * (steps - j + 1)) / steps;
      const depth = TREAD_M * j;
      const m = add(new THREE.BoxGeometry(width + 0.6, top, depth), stepMat, true);
      place(m, depth / 2, top / 2);
    }
  }
  return out;
}
