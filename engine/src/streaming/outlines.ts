// The outlines the round map draws in a streamed town. The squares built as a full street are too few and too near for
// a map (nine squares within 170 m, and none of them once the view rises), so the map reads the layer files of the
// squares it needs itself: the ones round the walker, or all of them overhead. Each square is read once and its
// outlines kept, nearest the focus first, a few files at a time, so the map fills in as they arrive and never waits.
import type { Chunk } from "@opentown/contracts";
import type { MapShapes } from "../feature";
import { addShapes, emptyShapes, mergeShapes } from "../map-shapes";
import type { StreetFiles } from "./street";

/** Files read at once. */
export const OUTLINE_READS_AT_ONCE = 4;

/** What the map needs next: a disc round a point in local metres, or the whole town. */
export type Need = { e: number; n: number; radiusM: number } | "whole";

export interface OutlineOptions {
  /** The area's index and a fetch pinned to its release; read the first time a square is wanted. */
  files(): Promise<StreetFiles>;
  /** Metres a square is across. */
  size: number;
  /** Takes longitude and latitude to local metres (east, north). */
  toLocal(lon: number, lat: number): [number, number];
  /** Called when a square's outlines arrive, so the map draws again. */
  changed(): void;
  onError?(e: unknown, cell: string): void;
  readsAtOnce?: number;
}

export class TownOutlines {
  /** Bumped whenever a square's outlines arrive. */
  revision = 0;
  private done = new Map<string, MapShapes>();
  /** Squares read and failed, or being read: not asked for again. */
  private tried = new Set<string>();
  private waiting = new Set<string>();
  private reading = 0;
  private focus: [number, number] = [0, 0];
  private made: { revision: number; shapes: MapShapes } | null = null;
  private lastNeed = "";
  private cells: Map<string, readonly [number, number]> | null = null;
  private opening: Promise<void> | null = null;
  private files: StreetFiles | null = null;

  constructor(private o: OutlineOptions) {}

  /** The outlines read so far, as one set; the same object until `revision` changes. */
  shapes(): MapShapes {
    if (this.made?.revision !== this.revision)
      this.made = { revision: this.revision, shapes: mergeShapes([...this.done.values()]) };
    return this.made.shapes;
  }

  /** Says what the map draws next. Cheap when it is the same squares as last time. */
  need(n: Need): void {
    const size = this.o.size;
    // Overhead, the squares nearest the last place walked to come first.
    if (n !== "whole") this.focus = [n.e, n.n];
    const box =
      n === "whole"
        ? "whole"
        : [n.e - n.radiusM, n.n - n.radiusM, n.e + n.radiusM, n.n + n.radiusM]
            .map((v) => Math.floor(v / size))
            .join("_");
    if (box === this.lastNeed) return;
    this.lastNeed = box;
    void this.open().then(() => {
      if (!this.cells) return;
      for (const [key, cell] of this.cells) {
        if (this.tried.has(key)) continue;
        if (n === "whole" || this.within(cell, n)) this.waiting.add(key);
      }
      this.pump();
    });
  }

  private within(cell: readonly [number, number], n: { e: number; n: number; radiusM: number }): boolean {
    const s = this.o.size;
    return (
      cell[0] * s <= n.e + n.radiusM &&
      (cell[0] + 1) * s >= n.e - n.radiusM &&
      cell[1] * s <= n.n + n.radiusM &&
      (cell[1] + 1) * s >= n.n - n.radiusM
    );
  }

  private open(): Promise<void> {
    this.opening ??= this.o
      .files()
      .then((files) => {
        this.files = files;
        this.cells = new Map();
        for (const [key, chunks] of files.index) {
          const [i, j] = key.split("_").map(Number);
          if (i === undefined || j === undefined || !Number.isFinite(i) || !Number.isFinite(j)) continue;
          if (chunks.some((c) => Object.keys(c.layers).length)) this.cells.set(key, [i, j]);
        }
      })
      .catch((e) => {
        // A failed read is asked for again by the next need.
        this.opening = null;
        this.lastNeed = "";
        this.o.onError?.(e, "index");
      });
    return this.opening;
  }

  private pump(): void {
    const limit = this.o.readsAtOnce ?? OUTLINE_READS_AT_ONCE;
    while (this.reading < limit && this.waiting.size) {
      let best: string | null = null;
      let bestD = Infinity;
      for (const key of this.waiting) {
        const c = this.cells!.get(key)!;
        const d = Math.hypot(
          (c[0] + 0.5) * this.o.size - this.focus[0],
          (c[1] + 0.5) * this.o.size - this.focus[1],
        );
        if (d < bestD) {
          best = key;
          bestD = d;
        }
      }
      this.waiting.delete(best!);
      this.tried.add(best!);
      this.reading++;
      void this.read(best!).finally(() => {
        this.reading--;
        this.pump();
      });
    }
  }

  private async read(key: string): Promise<void> {
    const files = this.files!;
    const wanted = new Map(
      files.manifest.layers
        .filter((l) => ["ribbon", "building", "surface"].includes(String(l.render?.recipe)))
        .map((l) => [l.key, l]),
    );
    try {
      const out = emptyShapes();
      const reads: Promise<void>[] = [];
      for (const c of files.index.get(key) ?? [])
        for (const [layerKey, ref] of Object.entries(c.layers)) {
          const layer = wanted.get(layerKey);
          if (!layer) continue;
          reads.push(
            files.json(new URL(ref.url, files.base).href).then((raw) => {
              addShapes(out, layer, (raw as Chunk).features, this.o.toLocal);
            }),
          );
        }
      await Promise.all(reads);
      this.done.set(key, out);
      this.revision++;
      this.o.changed();
    } catch (e) {
      this.o.onError?.(e, key);
    }
  }
}
