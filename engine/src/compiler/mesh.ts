// The triangles of one house. Every triangle is given its finish and its part when it is made, so a tap
// can still say what it hit. y is up. Pascal's geometry builder plugs in behind `TriangleSink`.
export const NO_FINISH = 255;

export const FINISHES = [
  "wall",
  "trim",
  "roof",
  "door",
  "foundation",
  "porch_floor",
  "railing",
  "garage",
  "glass",
  "fence",
  "leaf",
  "trunk",
  "wall2",
  "stone",
  "block",
  "shutter",
  "light",
  "walk",
  "hedge",
  "drive",
  "door2",
  "chimney",
  "garage2",
  "bed",
  "metal",
  "utility",
  "leaf2",
] as const;
export type FinishName = (typeof FINISHES)[number];

export type V3 = readonly [number, number, number];

/** The tiers, nearest first: a part is drawn in every tier from its `from` up to and including its `until`. */
export const TIERS = ["near", "middle", "far", "farthest"] as const;
export type Tier = (typeof TIERS)[number];

export interface PartInfo {
  id: number;
  /** What the part is, e.g. `window`, `siding`. */
  kind: string;
  /** The plan item it came from, when there is one. */
  source: string;
  /** The first tier index this part is drawn in (0: from the nearest). */
  from: number;
  /** The last tier index this part is drawn in. */
  until: number;
}

export interface Mesh {
  /** 9 numbers a triangle. */
  pos: Float32Array;
  /** One byte per vertex: 255 is lit, less is darker. */
  shade: Uint8Array;
  /** One per triangle: an index into FINISHES, or NO_FINISH. */
  finish: Uint8Array;
  /** One per triangle: an index into `parts`. */
  part: Uint16Array;
  parts: PartInfo[];
}

export interface TriangleSink {
  /** A triangle facing the way `out` points, whatever order its corners come in. */
  tri(a: V3, b: V3, c: V3, out: V3, finish: FinishName | null, part: number): void;
}

/** Soft darkening, baked per vertex: 0 (black) to 1 (lit). */
export type ShadeFn = (p: V3) => number;

/**
 * A triangle cut by horizontal planes into the pieces between them, so a baked darkening that changes with
 * height can change at a plane and not along the whole of a tall triangle. Pieces keep the winding.
 */
export function cutAtHeights(tri: readonly [V3, V3, V3], heights: readonly number[]): [V3, V3, V3][] {
  let pieces: V3[][] = [[...tri]];
  for (const h of heights) {
    const next: V3[][] = [];
    for (const poly of pieces) {
      if (poly.every((v) => v[1] <= h) || poly.every((v) => v[1] >= h)) {
        next.push(poly);
        continue;
      }
      const lo: V3[] = [];
      const hi: V3[] = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        (a[1] <= h ? lo : hi).push(a);
        if ((a[1] < h && b[1] > h) || (a[1] > h && b[1] < h)) {
          const t = (h - a[1]) / (b[1] - a[1]);
          const c: V3 = [a[0] + (b[0] - a[0]) * t, h, a[2] + (b[2] - a[2]) * t];
          lo.push(c);
          hi.push(c);
        }
        if (a[1] === h) hi.push(a);
      }
      for (const part of [lo, hi]) if (part.length >= 3) next.push(part);
      if (lo.length < 3 && hi.length < 3) next.push(poly);
    }
    pieces = next;
  }
  const out: [V3, V3, V3][] = [];
  for (const poly of pieces)
    for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0]!, poly[i]!, poly[i + 1]!]);
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export class MeshBuilder implements TriangleSink {
  private pos: number[] = [];
  private shade: number[] = [];
  private finish: number[] = [];
  private part: number[] = [];
  parts: PartInfo[] = [];

  constructor(private shadeAt: ShadeFn = () => 1) {}

  /** Start a part; later triangles name it. */
  begin(kind: string, source: string, until: number, from = 0): number {
    const id = this.parts.length;
    this.parts.push({ id, kind, source, from, until });
    return id;
  }

  tri(a: V3, b: V3, c: V3, out: V3, finish: FinishName | null, part: number) {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const n = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const flip = n[0]! * out[0] + n[1]! * out[1] + n[2]! * out[2] < 0;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      this.pos.push(round(p[0]), round(p[1]), round(p[2]));
      this.shade.push(Math.round(255 * Math.max(0, Math.min(1, this.shadeAt(p)))));
    }
    this.finish.push(finish === null ? NO_FINISH : FINISHES.indexOf(finish));
    this.part.push(part);
  }

  build(): Mesh {
    return {
      pos: Float32Array.from(this.pos),
      shade: Uint8Array.from(this.shade),
      finish: Uint8Array.from(this.finish),
      part: Uint16Array.from(this.part),
      parts: this.parts,
    };
  }
}

export const triangles = (m: Mesh) => m.finish.length;

/** Throws when any triangle has no finish: nothing outside may be left unpainted. */
export function assertFinished(m: Mesh, label = "house"): void {
  const bad: string[] = [];
  for (let t = 0; t < m.finish.length; t++) {
    if (m.finish[t] !== NO_FINISH) continue;
    const p = m.parts[m.part[t]!];
    bad.push(`${p?.kind ?? "?"} ${p?.source ?? ""}`.trim());
  }
  if (bad.length) {
    const kinds = [...new Set(bad)].slice(0, 5).join(", ");
    throw new Error(`${label}: ${bad.length} triangles have no finish (${kinds})`);
  }
}

/** Where each tier starts, in metres from the walker: near 0 to 22, middle 22 to 55, far 55 to 140, farthest past that. */
export const TIER_FROM_M = [0, 22, 55, 140] as const;

/** The tier index a house `distance` metres away is drawn in. */
export function tierFor(distance: number): number {
  let tier = 0;
  for (let i = 1; i < TIER_FROM_M.length; i++) if (distance >= TIER_FROM_M[i]!) tier = i;
  return tier;
}
