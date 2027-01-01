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

/** Times a square's read is tried before it is left alone. */
export const OUTLINE_RETRIES = 3;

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
  /** Outlines by square; a square read for its roads and water alone is kept under `key~r`. */
  private done = new Map<string, MapShapes>();
  /** Squares read or being read, as `key` or `key~r`: not asked for again unless a read failed. */
  private tried = new Set<string>();
  private failures = new Map<string, number>();
  /** Squares wanted, each whole or only for the roads and water that reach in from it. */
  private waiting = new Map<string, "whole" | "reach">();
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
      this.made = {
        revision: this.revision,
        shapes: mergeShapes([...this.done.values()]),
      };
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
        if (n === "whole" || this.within(cell, n, 0)) {
          if (!this.tried.has(key)) this.waiting.set(key, "whole");
        } else if (
          this.within(cell, n, this.o.size) &&
          !this.tried.has(key) &&
          !this.tried.has(`${key}~r`)
        ) {
          // A road or pond is stored whole in the one square that owns it and reaches into its neighbours, as the
          // street's own reader knows: read the ring of squares beside the disc for those layers.
          this.waiting.set(key, "reach");
        }
      }
      this.pump();
    });
  }

  private within(
    cell: readonly [number, number],
    n: { e: number; n: number; radiusM: number },
    margin: number,
  ): boolean {
    const s = this.o.size;
    const r = n.radiusM + margin;
    return (
      cell[0] * s <= n.e + r &&
      (cell[0] + 1) * s >= n.e - r &&
      cell[1] * s <= n.n + r &&
      (cell[1] + 1) * s >= n.n - r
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
          if (
            i === undefined ||
            j === undefined ||
            !Number.isFinite(i) ||
            !Number.isFinite(j)
          )
            continue;
          if (chunks.some((c) => Object.keys(c.layers).length))
            this.cells.set(key, [i, j]);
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
      for (const key of this.waiting.keys()) {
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
      const mode = this.waiting.get(best!)!;
      this.waiting.delete(best!);
      this.tried.add(mode === "whole" ? best! : `${best!}~r`);
      this.reading++;
      void this.read(best!, mode).finally(() => {
        this.reading--;
        this.pump();
      });
    }
  }

  private async read(key: string, mode: "whole" | "reach"): Promise<void> {
    const stored = mode === "whole" ? key : `${key}~r`;
    // A square already read for its roads and water is read now for its buildings alone.
    const reached = mode === "whole" && this.done.has(`${key}~r`);
    const files = this.files!;
    const wanted = new Map(
      files.manifest.layers
        .filter((l) =>
          (reached
            ? ["building"]
            : mode === "whole"
              ? ["ribbon", "building", "surface"]
              : ["ribbon", "surface"]
          ).includes(String(l.render?.recipe)),
        )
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
      if (mode === "reach" && this.done.has(key)) return;
      this.done.set(stored, out);
      // A whole read holds what the reach read held, unless that is kept beside it.
      if (mode === "whole" && !reached) this.done.delete(`${key}~r`);
      this.revision++;
      this.o.changed();
    } catch (e) {
      // One dropped request must not leave a hole until reload: ask again on the next need, a few times at most.
      const count = (this.failures.get(stored) ?? 0) + 1;
      this.failures.set(stored, count);
      if (count < OUTLINE_RETRIES) {
        this.tried.delete(stored);
        this.lastNeed = "";
      }
      this.o.onError?.(e, key);
    }
  }
}
