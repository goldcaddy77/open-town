// Triangles with a colour each vertex, collected by the part builders. Positions are given as
// (east, up, north) in metres and stored y up, z south, like the other recipes.
import type { V2 } from "./frame";

export type P3 = [number, number, number];

export class Mesher {
  pos: number[] = [];
  col: number[] = [];
  /** The tag given to every triangle drawn from now on (which part it belongs to); -1 for none. */
  tag = -1;
  /** One tag per triangle. */
  tags: number[] = [];

  /** A quad whose front faces the way `out` (east, up, north) points, whatever order its corners come in. */
  quad(a: P3, b: P3, c: P3, d: P3, out: P3, color: [number, number, number]) {
    const w = (p: P3): P3 => [p[0], p[1], -p[2]];
    const [A, B, C, D] = [w(a), w(b), w(c), w(d)];
    const o = w(out);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const n = [
      ab[1]! * ac[2]! - ab[2]! * ac[1]!,
      ab[2]! * ac[0]! - ab[0]! * ac[2]!,
      ab[0]! * ac[1]! - ab[1]! * ac[0]!,
    ];
    const flip = n[0]! * o[0] + n[1]! * o[1] + n[2]! * o[2] < 0;
    const tris = flip ? [A, C, B, A, D, C] : [A, B, C, A, C, D];
    this.tags.push(this.tag, this.tag);
    for (const v of tris) {
      this.pos.push(v[0], v[1], v[2]);
      this.col.push(color[0], color[1], color[2]);
    }
  }

  /** One triangle whose front faces the way `out` points. */
  tri(a: P3, b: P3, c: P3, out: P3, color: [number, number, number]) {
    const w = (p: P3): P3 => [p[0], p[1], -p[2]];
    const [A, B, C] = [w(a), w(b), w(c)];
    const o = w(out);
    const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const ac = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const n = [
      ab[1]! * ac[2]! - ab[2]! * ac[1]!,
      ab[2]! * ac[0]! - ab[0]! * ac[2]!,
      ab[0]! * ac[1]! - ab[1]! * ac[0]!,
    ];
    const flip = n[0]! * o[0] + n[1]! * o[1] + n[2]! * o[2] < 0;
    this.tags.push(this.tag);
    for (const v of flip ? [A, C, B] : [A, B, C]) {
      this.pos.push(v[0], v[1], v[2]);
      this.col.push(color[0], color[1], color[2]);
    }
  }

  /** A rectangle on a wall: `at` is its centre on the wall (east, north), `y0`..`y1` its height. */
  rect(
    at: V2,
    tangent: V2,
    normal: V2,
    off: number,
    half: number,
    y0: number,
    y1: number,
    color: [number, number, number],
  ) {
    const p = (s: number, y: number): P3 => [
      at[0] + tangent[0] * s + normal[0] * off,
      y,
      at[1] + tangent[1] * s + normal[1] * off,
    ];
    this.quad(p(-half, y0), p(half, y0), p(half, y1), p(-half, y1), [normal[0], 0, normal[1]], color);
  }

  /** Like `rect`, with one colour along the bottom edge and another along the top: a gradient up the face. */
  rectGradient(
    at: V2,
    tangent: V2,
    normal: V2,
    off: number,
    half: number,
    y0: number,
    y1: number,
    bottom: [number, number, number],
    top: [number, number, number],
  ) {
    const from = this.pos.length;
    this.rect(at, tangent, normal, off, half, y0, y1, bottom);
    // Corners at the top edge are the ones at `y1`.
    for (let i = from; i < this.pos.length; i += 3) {
      if (this.pos[i + 1] === y1) {
        this.col[i] = top[0];
        this.col[i + 1] = top[1];
        this.col[i + 2] = top[2];
      }
    }
  }

  get size() {
    return this.pos.length / 9;
  }
}
