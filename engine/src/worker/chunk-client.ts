// The page's end of the chunk worker. One request out, one answer back, matched by id. Where a worker cannot
// start (none in the browser, a blocked script) `startChunkWorker` gives null, and a worker that dies later
// rejects what it was holding: the caller builds those on its own thread.
import type { BuiltChunk, ChunkRequest, Triangles } from "./chunk-builder";

/** The part of a `Worker` the client uses, so a test can stand one in. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: { id: number; built: BuiltChunk } }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessageerror?: ((e: unknown) => void) | null;
}

export interface ChunkWorker {
  /** Builds one chunk's arrays; rejects when the worker fails, and every later call rejects too. */
  build(tris: Triangles, eye: [number, number, number]): Promise<BuiltChunk>;
  stop(): void;
}

const startModuleWorker = (): WorkerLike =>
  new Worker(new URL("./chunk-worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;

export function startChunkWorker(make: () => WorkerLike = startModuleWorker): ChunkWorker | null {
  let worker: WorkerLike;
  try {
    if (typeof Worker === "undefined") return null;
    worker = make();
  } catch {
    return null;
  }
  let nextId = 0;
  let dead = false;
  const waiting = new Map<number, { ok: (b: BuiltChunk) => void; fail: (e: Error) => void }>();
  const die = (why: string) => {
    dead = true;
    for (const w of waiting.values()) w.fail(new Error(why));
    waiting.clear();
    worker.terminate();
  };
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    w?.ok(e.data.built);
  };
  worker.onerror = () => die("the chunk worker failed");
  worker.onmessageerror = () => die("the chunk worker sent something unreadable");
  return {
    build: (tris, eye) =>
      new Promise((ok, fail) => {
        if (dead) return fail(new Error("the chunk worker is stopped"));
        const id = nextId++;
        waiting.set(id, { ok, fail });
        const request: ChunkRequest = { id, tris, eye };
        try {
          worker.postMessage(request);
        } catch (e) {
          waiting.delete(id);
          die("the chunk worker would not take a request");
          fail(e instanceof Error ? e : new Error(String(e)));
        }
      }),
    stop: () => die("the chunk worker is stopped"),
  };
}
