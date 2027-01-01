// The town's land: one coarse height mesh per 800 m superchunk, drawn under everything else so buildings, roads and
// trees stand on hills instead of a flat sheet. The files are small (a 20 m grid) and come before the tiles' own
// geometry. Where a square's full street is drawn, its own ground takes over and the coarse land leaves that square.
import { ChunkGround, type GroundNodes, nodesOf, sampleNodes } from "@opentown/contracts";
import * as THREE from "three";

interface LandPiece {
  nodes: GroundNodes;
  mesh: THREE.Mesh;
  /** 200 m cells (`i_j`) whose street is drawn: the land has no triangles there. */
  hidden: Set<string>;
}

export class TownLand {
  readonly group = new THREE.Group();
  private readonly pieces = new Map<number, LandPiece>();
  /** The streets now drawn, by cell, so a land file that arrives late still leaves them. */
  private readonly covered = new Set<string>();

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
    mesh.geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    const piece: LandPiece = { nodes, mesh, hidden: new Set() };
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

  /** The cells whose street is drawn: the land has no triangles over them. */
  cover(cells: Iterable<string>): void {
    this.covered.clear();
    for (const c of cells) this.covered.add(c);
    for (const piece of this.pieces.values()) this.reindex(piece);
  }

  /** The triangles of a piece, minus the quads whose middle is in a covered cell. */
  private reindex(piece: LandPiece): void {
    const { cols, rows, cell_m, e0, n0 } = piece.nodes;
    const index: number[] = [];
    for (let j = 0; j + 1 < rows; j++)
      for (let i = 0; i + 1 < cols; i++) {
        const mid = [e0 + (i + 0.5) * cell_m, n0 + (j + 0.5) * cell_m] as const;
        if (this.covered.has(`${Math.floor(mid[0] / this.chunkM)}_${Math.floor(mid[1] / this.chunkM)}`))
          continue;
        const a = j * cols + i;
        const [b, c, d] = [a + 1, a + cols + 1, a + cols];
        // Counter-clockwise from above, in the engine's frame (z is minus north).
        index.push(a, b, c, a, c, d);
      }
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
