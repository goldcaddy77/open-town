// The town's land: one coarse height mesh per 800 m superchunk, drawn under everything else so buildings, roads and
// trees stand on hills instead of a flat sheet. The files are small (a 20 m grid) and come before the tiles' own
// geometry. Where a square's full street is drawn, its own ground takes over and the coarse land leaves that square.
import { ChunkGround, type GroundNodes, nodesOf, sampleNodes } from "@opentown/contracts";
import * as THREE from "three";

/** What the land needs of a drawn square: which one it is, and the meshes of its lawn. */
export interface LandSquare {
  cell: readonly [number, number];
  groundMeshes: readonly THREE.Mesh[];
}

/** Which side of a square: the land beside it is across that side. */
type Side = "west" | "east" | "south" | "north";
/** The lawn's points along one side of a square: distance along the side (east or north, metres) and height, nearest the start first. */
type SideLine = readonly (readonly [number, number])[];
/** How near a side a vertex is taken to lie on it, metres (the meshes hold float32). */
const ON_SIDE_M = 1e-3;

interface LandPiece {
  nodes: GroundNodes;
  mesh: THREE.Mesh;
  /** The nodes' own positions (x, y, z a node), before any is moved to meet a square's lawn. */
  base: Float32Array;
  /** 200 m cells (`i_j`) whose street is drawn: the land has no triangles there. */
  hidden: Set<string>;
}

export class TownLand {
  readonly group = new THREE.Group();
  private readonly pieces = new Map<number, LandPiece>();
  /** The streets now drawn, by cell, so a land file that arrives late still leaves them. */
  private readonly covered = new Set<string>();
  /** The lawn's points along each outer side of a drawn square, by `${cell}:${side}`: the land beside it holds them. */
  private readonly sides = new Map<string, SideLine>();

  constructor(
    private readonly material: THREE.Material,
    /** Metres a chunk is across: the square a street covers. */
    private readonly chunkM = 200,
  ) {
    this.group.name = "town-land";
  }

  /** Adds one superchunk's land. A second file for the same superchunk replaces the first. */
  add(superchunkId: number, file: unknown): void {
    const nodes = nodesOf(ChunkGround.parse(file));
    const old = this.pieces.get(superchunkId);
    if (old) {
      old.mesh.removeFromParent();
      old.mesh.geometry.dispose();
    }
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    mesh.name = `land-${superchunkId}`;
    mesh.receiveShadow = true;
    const { cols, rows, cell_m, e0, n0, h } = nodes;
    const position = new Float32Array(cols * rows * 3);
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++)
        position.set([e0 + i * cell_m, h[j * cols + i]!, -(n0 + j * cell_m)], (j * cols + i) * 3);
    const piece: LandPiece = { nodes, mesh, base: position, hidden: new Set() };
    this.pieces.set(superchunkId, piece);
    this.group.add(mesh);
    this.reindex(piece);
  }

  /** The land's height at a point, metres above the town's datum, or null where no land file has come. */
  height(e: number, n: number): number | null {
    for (const { nodes } of this.pieces.values()) {
      const { e0, n0, cols, rows, cell_m } = nodes;
      if (e >= e0 && n >= n0 && e <= e0 + (cols - 1) * cell_m && n <= n0 + (rows - 1) * cell_m)
        return sampleNodes(nodes, e, n);
    }
    return null;
  }

  /** How many superchunks have their land. */
  get count(): number {
    return this.pieces.size;
  }

  /** Whether any land is drawn at all. */
  get loaded(): boolean {
    return this.pieces.size > 0;
  }

  /**
   * The cells whose street is drawn: the land has no triangles over them. Given the squares too, the land beside one
   * holds the points of its lawn along the side they share, at the lawn's heights, so the two meet without an open edge.
   */
  cover(cells: Iterable<string>, squares: readonly LandSquare[] = []): void {
    this.covered.clear();
    for (const c of cells) this.covered.add(c);
    this.sides.clear();
    for (const sq of squares) this.takeSides(sq);
    for (const piece of this.pieces.values()) this.reindex(piece);
  }

  /** Reads the lawn's points off the four sides of a square (a side with none is left as the land's own line). */
  private takeSides(sq: LandSquare): void {
    const [ci, cj] = sq.cell;
    const [w, s, e, n] = [ci * this.chunkM, cj * this.chunkM, (ci + 1) * this.chunkM, (cj + 1) * this.chunkM];
    const found: Record<Side, Map<number, number>> = {
      west: new Map(),
      east: new Map(),
      south: new Map(),
      north: new Map(),
    };
    /** Keeps the lowest height at a place, as the ground does where two pieces hold one point at two heights. */
    const put = (side: Side, t: number, y: number) => {
      const key = Math.round(t * 1e4);
      const old = found[side].get(key);
      if (old === undefined || y < old) found[side].set(key, y);
    };
    for (const mesh of sq.groundMeshes) {
      const a = mesh.geometry.getAttribute("position");
      for (let k = 0; k < a.count; k++) {
        const [x, y, north] = [a.getX(k), a.getY(k), -a.getZ(k)];
        if (Math.abs(x - w) < ON_SIDE_M) put("west", north, y);
        if (Math.abs(x - e) < ON_SIDE_M) put("east", north, y);
        if (Math.abs(north - s) < ON_SIDE_M) put("south", x, y);
        if (Math.abs(north - n) < ON_SIDE_M) put("north", x, y);
      }
    }
    for (const [side, points] of Object.entries(found) as [Side, Map<number, number>][])
      if (points.size > 1)
        this.sides.set(
          `${ci}_${cj}:${side}`,
          [...points].sort((p, q) => p[0] - q[0]).map(([key, y]) => [key / 1e4, y] as const),
        );
  }

  /**
   * The triangles of a piece, minus the quads whose middle is in a covered cell. A quad beside a covered square is cut
   * at the lawn's points on the side they share, and its corners on that side take the lawn's heights there.
   */
  private reindex(piece: LandPiece): void {
    const { cols, rows, cell_m, e0, n0 } = piece.nodes;
    const cellOf = (e: number, n: number) => `${Math.floor(e / this.chunkM)}_${Math.floor(n / this.chunkM)}`;
    const position = piece.base.slice();
    const heightAt = (ci: number, cj: number) => position[(cj * cols + ci) * 3 + 1]!;
    /** A quad's corners, counter-clockwise from the south-west one; side k runs from corner k to the next. */
    const corner = (i: number, j: number, k: number): [number, number] =>
      [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ][k]! as [number, number];
    /** The lawn's line along the side of the square the quad's neighbour is in, when there is one. */
    const lineOf = (nearMid: readonly [number, number], side: Side): SideLine | undefined =>
      this.covered.has(cellOf(nearMid[0], nearMid[1]))
        ? this.sides.get(`${cellOf(nearMid[0], nearMid[1])}:${side}`)
        : undefined;
    const heightOn = (line: SideLine, t: number): number => {
      if (t <= line[0]![0]) return line[0]![1];
      for (let k = 1; k < line.length; k++)
        if (t <= line[k]![0]) {
          const [[t0, y0], [t1, y1]] = [line[k - 1]!, line[k]!];
          return y0 + ((y1 - y0) * (t - t0)) / (t1 - t0);
        }
      return line[line.length - 1]![1];
    };
    const index: number[] = [];
    const extra: number[] = [];
    const cut: { quad: [number, number]; lines: (SideLine | undefined)[] }[] = [];
    for (let j = 0; j + 1 < rows; j++)
      for (let i = 0; i + 1 < cols; i++) {
        const mid = [e0 + (i + 0.5) * cell_m, n0 + (j + 0.5) * cell_m] as const;
        if (this.covered.has(cellOf(mid[0], mid[1]))) continue;
        const a = j * cols + i;
        // Side order: south, east, north, west (counter-clockwise from above), the neighbour's side facing this quad.
        const lines = [
          lineOf([mid[0], mid[1] - cell_m], "north"),
          lineOf([mid[0] + cell_m, mid[1]], "west"),
          lineOf([mid[0], mid[1] + cell_m], "south"),
          lineOf([mid[0] - cell_m, mid[1]], "east"),
        ];
        if (lines.some(Boolean)) {
          cut.push({ quad: [i, j], lines });
          continue;
        }
        const [b, c, d] = [a + 1, a + cols + 1, a + cols];
        // Counter-clockwise from above, in the engine's frame (z is minus north).
        index.push(a, b, c, a, c, d);
      }
    // The corners on a side the lawn shares slide along it to the lawn's nearest point (a node left between two of its
    // points would lie on the lawn's edge without being one of its vertices) and take its height there, so every quad
    // beside one agrees.
    const snapped = new Set<number>();
    for (const {
      quad: [i, j],
      lines,
    } of cut)
      lines.forEach((line, side) => {
        if (!line) return;
        for (const [ci, cj] of [corner(i, j, side), corner(i, j, (side + 1) % 4)]) {
          const [node, even] = [cj * cols + ci, side % 2 === 0];
          if (snapped.has(node * 2 + (side % 2))) continue;
          snapped.add(node * 2 + (side % 2));
          const grid = even ? e0 + ci * cell_m : n0 + cj * cell_m;
          const near = line.reduce((best, p) =>
            Math.abs(p[0] - grid) < Math.abs(best[0] - grid) ? p : best,
          );
          const t = Math.abs(near[0] - grid) <= cell_m / 4 ? near[0] : grid;
          if (even) position[node * 3] = t;
          else position[node * 3 + 2] = -t;
          position[node * 3 + 1] = heightOn(line, t);
        }
      });
    /** A point the quads beside a square add to the nodes: its index in the positions. */
    const addPoint = (x: number, y: number, z: number): number => {
      extra.push(x, y, z);
      return cols * rows + extra.length / 3 - 1;
    };
    for (const {
      quad: [i, j],
      lines,
    } of cut) {
      // The outline, by vertex, with the lawn's points in on the sides it shares: a fan from the middle fills it.
      const ring: number[] = [];
      for (let side = 0; side < 4; side++) {
        const [ci, cj] = corner(i, j, side);
        const [ti, tj] = corner(i, j, (side + 1) % 4);
        const [from, to] = [(cj * cols + ci) * 3, (tj * cols + ti) * 3];
        ring.push(cj * cols + ci);
        const line = lines[side];
        if (!line) continue;
        const even = side % 2 === 0;
        const [t0, t1] = even ? [position[from]!, position[to]!] : [-position[from + 2]!, -position[to + 2]!];
        const inside = line.filter(([t]) => t > Math.min(t0, t1) + 1e-6 && t < Math.max(t0, t1) - 1e-6);
        if (t1 < t0) inside.reverse();
        for (const [t, y] of inside)
          ring.push(even ? addPoint(t, y, position[from + 2]!) : addPoint(position[from]!, y, -t));
      }
      const middle = addPoint(
        e0 + (i + 0.5) * cell_m,
        [0, 1, 2, 3].reduce((sum, k) => sum + heightAt(...corner(i, j, k)), 0) / 4,
        -(n0 + (j + 0.5) * cell_m),
      );
      for (let k = 0; k < ring.length; k++) index.push(middle, ring[k]!, ring[(k + 1) % ring.length]!);
    }
    const all = new Float32Array(position.length + extra.length);
    all.set(position);
    all.set(extra, position.length);
    piece.mesh.geometry.setAttribute("position", new THREE.BufferAttribute(all, 3));
    piece.mesh.geometry.setIndex(index);
    piece.mesh.geometry.computeVertexNormals();
    piece.mesh.geometry.computeBoundingSphere();
    piece.mesh.geometry.computeBoundingBox();
  }

  dispose(): void {
    for (const p of this.pieces.values()) p.mesh.geometry.dispose();
    this.pieces.clear();
    this.group.removeFromParent();
  }
}

/** Whether the flat sheet may give way to the land: every file expected is in, and at least one was expected (no ground means no land file). */
export const landIsWhole = (have: number, expected: number): boolean => expected > 0 && have >= expected;

/**
 * The land's own material: a plain lawn green, pushed back in depth so a road laid on it at any distance wins. It
 * draws its upper side only: every triangle faces up, and at a crest the near triangle is almost edge-on, so the dark
 * underside of the one behind it would show through as a thin line.
 */
export function landMaterial(): THREE.Material {
  const m = new THREE.MeshLambertMaterial({ color: "#7c9a5a", side: THREE.FrontSide });
  m.polygonOffset = true;
  m.polygonOffsetFactor = 3;
  m.polygonOffsetUnits = 3;
  return m;
}

/** Fetches each superchunk's land and adds it as it arrives. A file that cannot be had leaves that stretch of the town on the flat sheet. */
export async function loadLand(
  land: TownLand,
  urls: ReadonlyMap<number, string>,
  fetcher: (url: string) => Promise<Response>,
  arrived?: (superchunkId: number) => void,
): Promise<void> {
  await Promise.all(
    [...urls].map(async ([id, url]) => {
      try {
        const res = await fetcher(url);
        if (!res.ok) throw new Error(`${res.status} loading ${url}`);
        land.add(id, await res.json());
        arrived?.(id);
      } catch (e) {
        console.warn("a stretch of the town's land could not be loaded", e);
      }
    }),
  );
}
