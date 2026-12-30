// Reading the packed files back (in the browser or anywhere): `OTH1` bytes to a mesh, a mesh to something
// three.js draws, and a house that swaps between its tier files by how far away the walker is. Nothing here
// touches the filesystem or zlib, so the site can use it.
import * as THREE from "three";
import { FINISHES, type FinishName, type Mesh, type PartInfo, TIERS, tierFor, triangles } from "./mesh";

/** The part of `manifest.json` the page needs. */
export interface HouseManifest {
  name: string;
  palette: Record<FinishName, string>;
  parts: [number, string, string][];
  tiers: { tier: string; file: string; triangles: number }[];
}

/** Bytes of one tier file back to the mesh they were written from. */
export function decode(bytes: Uint8Array, parts: PartInfo[] = []): Mesh {
  if (bytes.length < 8 || String.fromCharCode(...bytes.subarray(0, 4)) !== "OTH1")
    throw new Error("not a house tier file");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(4, true);
  if (bytes.length !== 8 + n * 36 + n * 2 + n * 3 + n) throw new Error("house tier file is the wrong size");
  const pos = new Float32Array(n * 9);
  let o = 8;
  for (let i = 0; i < n * 9; i++, o += 4) pos[i] = dv.getFloat32(o, true);
  const part = new Uint16Array(n);
  for (let i = 0; i < n; i++, o += 2) part[i] = dv.getUint16(o, true);
  const shade = bytes.slice(o, o + n * 3);
  o += n * 3;
  const finish = bytes.slice(o, o + n);
  return { pos, shade, finish, part, parts };
}

export function partsOf(manifest: HouseManifest): PartInfo[] {
  return manifest.parts.map(([id, kind, source]) => ({ id, kind, source, from: 0, until: 0 }));
}

/** A mesh as one three.js mesh a finish: the finish's colour times the baked darkening, a vertex at a time. */
export function meshObject(m: Mesh, palette: Record<FinishName, string>): THREE.Group {
  const group = new THREE.Group();
  const n = triangles(m);
  for (let f = 0; f < FINISHES.length; f++) {
    const tris: number[] = [];
    for (let t = 0; t < n; t++) if (m.finish[t] === f) tris.push(t);
    if (!tris.length) continue;
    const base = new THREE.Color(palette[FINISHES[f]!]);
    const pos = new Float32Array(tris.length * 9);
    const col = new Float32Array(tris.length * 9);
    tris.forEach((t, i) => {
      pos.set(m.pos.subarray(t * 9, t * 9 + 9), i * 9);
      for (let v = 0; v < 3; v++) {
        const s = m.shade[t * 3 + v]! / 255;
        col.set([base.r * s, base.g * s, base.b * s], i * 9 + v * 3);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.name = FINISHES[f]!;
    // Part id of each drawn triangle, so a tap on `faceIndex` can be traced to its part (`m.parts[id]`).
    mesh.userData.part = Uint16Array.from(tris, (t) => m.part[t]!);
    mesh.userData.parts = m.parts;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** One house in its four versions; only the one for the walker's distance is shown. */
export class HouseLod extends THREE.Group {
  readonly tiers: THREE.Group[];
  tier = -1;

  constructor(meshes: Mesh[], palette: Record<FinishName, string>) {
    super();
    if (meshes.length !== TIERS.length) throw new Error(`a house has ${TIERS.length} versions`);
    this.tiers = meshes.map((m) => meshObject(m, palette));
    for (const t of this.tiers) {
      t.visible = false;
      this.add(t);
    }
    this.show(0);
  }

  show(tier: number): void {
    if (tier === this.tier) return;
    this.tiers.forEach((t, i) => {
      t.visible = i === tier;
    });
    this.tier = tier;
  }

  /** Pick the version for a walker standing at `from`, in the same units as the house's position. */
  update(from: THREE.Vector3): number {
    const here = this.getWorldPosition(new THREE.Vector3());
    this.show(tierFor(here.distanceTo(from)));
    return this.tier;
  }
}

/** Fetch and build one packed house from `${base}/<name>.manifest.json` and its four tier files. */
export async function loadHouse(base: string, name: string): Promise<HouseLod> {
  const res0 = await fetch(`${base}/${name}.manifest.json`);
  if (!res0.ok) throw new Error(`${name}.manifest.json: ${res0.status}`);
  const manifest = (await res0.json()) as HouseManifest;
  const parts = partsOf(manifest);
  const meshes = await Promise.all(
    manifest.tiers.map(async (t) => {
      const res = await fetch(`${base}/${t.file}`);
      if (!res.ok) throw new Error(`${t.file}: ${res.status}`);
      return decode(new Uint8Array(await res.arrayBuffer()), parts);
    }),
  );
  return new HouseLod(meshes, manifest.palette);
}
