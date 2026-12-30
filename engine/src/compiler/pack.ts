// The packer: a compiled house to one file a tier. A part is kept in a tier when its `until` reaches it, so
// a walker far away is sent only the parts that can be seen from there. Bytes are fixed by the input alone:
// no clock, no random, no order that depends on the machine.
import { gzipSync } from "node:zlib";
import { compileHouse, type Palette } from "./compile";
import { assertFinished, FINISHES, type Mesh, TIERS, type Tier, triangles } from "./mesh";
import { cullHidden, take } from "./vis";

export const NEAR_LIMIT = 20_000;
export const FAR_LIMIT = 600;

/** Keep only the triangles whose part is drawn in tier `index` (0 near, 1 middle, 2 far, 3 farthest). */
export function filterTier(m: Mesh, index: number): Mesh {
  const keep: number[] = [];
  for (let t = 0; t < m.finish.length; t++) {
    const p = m.parts[m.part[t]!]!;
    if (p.from <= index && p.until >= index) keep.push(t);
  }
  return take(m, keep);
}

/** What one tier holds: its parts, then only what a walker standing where the tier is used could see. */
export function tierMesh(m: Mesh, index: number): Mesh {
  return cullHidden(filterTier(m, index));
}

/** `OTH1`, triangle count, then positions, parts, shade and finishes, all little endian. */
export function encode(m: Mesh): Uint8Array {
  const n = triangles(m);
  const out = new Uint8Array(8 + n * 36 + n * 2 + n * 3 + n);
  const dv = new DataView(out.buffer);
  out.set([0x4f, 0x54, 0x48, 0x31], 0);
  dv.setUint32(4, n, true);
  let o = 8;
  for (let i = 0; i < n * 9; i++, o += 4) dv.setFloat32(o, m.pos[i]!, true);
  for (let i = 0; i < n; i++, o += 2) dv.setUint16(o, m.part[i]!, true);
  out.set(m.shade, o);
  o += n * 3;
  out.set(m.finish, o);
  return out;
}

export interface TierFile {
  tier: Tier;
  name: string;
  triangles: number;
  bytes: Uint8Array;
  gzip: number;
}

export interface Packed {
  files: TierFile[];
  /** `manifest.json`: palette, parts table and what each tier holds. */
  manifest: string;
}

export interface Limits {
  near: number;
  far: number;
}

/** Compile and pack one house; fails when any triangle has no finish or a tier is over its limit. */
export function packHouse(plan: unknown, description: unknown, name: string, limits?: Limits): Packed {
  const { mesh, palette } = compileHouse(plan, description);
  return packMeshes(mesh, palette, name, limits);
}

/** The packer proper: one compiled house in, tier files and a manifest out. */
export function packMeshes(
  mesh: Mesh,
  palette: Palette,
  name: string,
  limits: Limits = { near: NEAR_LIMIT, far: FAR_LIMIT },
): Packed {
  assertFinished(mesh, name);
  const files: TierFile[] = TIERS.map((tier, i) => {
    // The farthest version is the house's hull parts, drawn as they are: nothing in it is buried.
    const m = i === 3 ? filterTier(mesh, 3) : tierMesh(mesh, i);
    const bytes = encode(m);
    return {
      tier,
      name: `${name}.${tier}.bin`,
      triangles: triangles(m),
      bytes,
      gzip: gzipSync(bytes, { level: 9 }).length,
    };
  });
  const near = files[0]!;
  const far = files[2]!;
  if (near.triangles >= limits.near)
    throw new Error(`${name}: near has ${near.triangles} triangles, limit ${limits.near}`);
  if (far.triangles >= limits.far)
    throw new Error(`${name}: far has ${far.triangles} triangles, limit ${limits.far}`);
  const manifest = JSON.stringify(
    {
      name,
      palette,
      finishes: FINISHES,
      parts: mesh.parts.map((p) => [p.id, p.kind, p.source]),
      tiers: files.map((f) => ({ tier: f.tier, file: f.name, triangles: f.triangles, gzip: f.gzip })),
    },
    null,
    1,
  );
  return { files, manifest };
}
