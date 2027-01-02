// The round map's picture of the whole town, drawn from the rough (overview) files the page already holds for the town:
// one file for each 800 m superchunk, with its streets, buildings and water. It reads only those files, each once,
// and nothing else, so the picture does not change as the squares near the walker arrive.
import { type DecodedBlob, FLAG_CANOPY, FLAG_ROAD, FLAG_WATER } from "@opentown/contracts";
import type { MapShapes } from "../feature";
import { emptyShapes, mergeShapes } from "../map-shapes";

/** A street's width when its overview gives none, metres. */
const DEFAULT_ROAD_M = 7;

/** The streets, buildings and water of one overview file, in local metres (east, north). Trees and other lines are left out. */
export function roughShapes(blob: DecodedBlob): MapShapes {
  const out = emptyShapes();
  for (const f of blob.features) {
    const line = f.points_cm.map(([x, y]) => [x / 100, y / 100] as [number, number]);
    const flags = f.facade.flags;
    if (f.kind === "line") {
      if ((flags & FLAG_ROAD) !== 0 && line.length > 1)
        out.roads.push({ line, width: f.facade.uv_cm > 0 ? f.facade.uv_cm / 100 : DEFAULT_ROAD_M });
    } else if (line.length > 2) {
      if ((flags & FLAG_WATER) !== 0) out.water.push(line);
      else if ((flags & FLAG_CANOPY) === 0) out.buildings.push(line);
    }
  }
  return out;
}

export interface RoughOptions {
  /** The overview files of the town, one for each superchunk that has one. */
  urls: readonly string[];
  /** Reads and decodes one file. */
  read(url: string): Promise<DecodedBlob>;
  /** Called when a file's shapes arrive, so the map draws again. */
  changed(): void;
  onError?(e: unknown, url: string): void;
  /** Files read at once. */
  readsAtOnce?: number;
}

/** Files read at once. */
export const ROUGH_READS_AT_ONCE = 4;
/** Times a file's read is tried before it is left alone. */
export const ROUGH_TRIES = 3;

export class RoughOutlines {
  /** Bumped whenever a file's shapes arrive. */
  revision = 0;
  private done = new Map<string, MapShapes>();
  private waiting: string[] | null = null;
  private failures = new Map<string, number>();
  private reading = 0;
  private made: { revision: number; shapes: MapShapes } | null = null;

  constructor(private o: RoughOptions) {}

  /** The shapes read so far, as one set; the same object until `revision` changes. */
  shapes(): MapShapes {
    if (this.made?.revision !== this.revision)
      this.made = { revision: this.revision, shapes: mergeShapes([...this.done.values()]) };
    return this.made.shapes;
  }

  /** Starts reading the town's overview files, once; asking again changes nothing. */
  need(): void {
    if (this.waiting) return;
    this.waiting = [...this.o.urls];
    this.pump();
  }

  private pump(): void {
    const limit = this.o.readsAtOnce ?? ROUGH_READS_AT_ONCE;
    while (this.reading < limit && this.waiting?.length) {
      const url = this.waiting.shift()!;
      this.reading++;
      void this.read(url).finally(() => {
        this.reading--;
        this.pump();
      });
    }
  }

  private async read(url: string): Promise<void> {
    try {
      this.done.set(url, roughShapes(await this.o.read(url)));
      this.revision++;
      this.o.changed();
    } catch (e) {
      // A dropped request must not leave a hole until reload: the file goes to the back of the line, a few times at most.
      const count = (this.failures.get(url) ?? 0) + 1;
      this.failures.set(url, count);
      if (count < ROUGH_TRIES) this.waiting?.push(url);
      this.o.onError?.(e, url);
    }
  }
}
