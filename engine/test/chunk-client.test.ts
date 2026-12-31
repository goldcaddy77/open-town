// The page's end of the chunk worker: what it hands back, and what it does when the worker cannot start, fails or is stopped.
import { expect, test } from "bun:test";
import { BufferPool, buildChunk, installWorker, type Triangles } from "../src/worker/chunk-builder";
import { startChunkWorker, type WorkerLike } from "../src/worker/chunk-client";

const tris = (): Triangles => ({
  position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1]),
  uv: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  version: new Uint32Array([0, 2]),
  layer: new Uint32Array([5, 6]),
  wall: new Uint32Array([0, 1]),
  glass: new Uint8Array([0, 1]),
  shade: new Float32Array([1, 1, 1, 0.5, 0.5, 0.5]),
});

/** A worker that runs the real worker entry in this thread. */
function inThread(): WorkerLike {
  const scope = {
    onmessage: null as ((e: { data: never }) => void) | null,
    postMessage: (m: unknown) => queueMicrotask(() => w.onmessage?.({ data: m as never })),
  };
  installWorker(scope as never);
  const w: WorkerLike = {
    postMessage: (m) => scope.onmessage?.({ data: m as never }),
    terminate() {},
    onmessage: null,
    onerror: null,
  };
  return w;
}

test("a chunk built by the worker is the chunk built here", async () => {
  const worker = startChunkWorker(inThread)!;
  const made = await worker.build(tris(), [0, 0, 0]);
  const here = buildChunk(tris(), [0, 0, 0], new BufferPool());
  expect([...made.opaque.position]).toEqual([...here.opaque.position]);
  expect([...made.opaque.aLayer]).toEqual([...here.opaque.aLayer]);
  expect(made.opaque.position.length).toBe(9);
});

test("two requests in flight each get their own answer", async () => {
  const worker = startChunkWorker(inThread)!;
  const [a, b] = await Promise.all([worker.build(tris(), [0, 0, 0]), worker.build(tris(), [0, 0, 0])]);
  expect(a).not.toBe(b);
  expect(a.opaque.position.length).toBe(b.opaque.position.length);
});

test("no worker starts: none where the browser has no Worker, none where starting one throws", () => {
  expect(
    startChunkWorker(() => {
      throw new Error("blocked");
    }),
  ).toBeNull();
  const saved = globalThis.Worker;
  // @ts-expect-error a browser without workers has no Worker at all
  delete globalThis.Worker;
  try {
    expect(startChunkWorker(inThread)).toBeNull();
  } finally {
    globalThis.Worker = saved;
  }
});

test("a worker that fails rejects what it holds and every request after it", async () => {
  let w!: WorkerLike;
  const worker = startChunkWorker(() => (w = { ...inThread(), postMessage() {} }))!;
  const held = worker.build(tris(), [0, 0, 0]);
  w.onerror?.(new Error("boom"));
  await expect(held).rejects.toThrow("failed");
  await expect(worker.build(tris(), [0, 0, 0])).rejects.toThrow("stopped");
});

test("a worker that cannot take a request, and one that is stopped, reject instead of waiting for ever", async () => {
  const refusing = startChunkWorker(() => ({
    ...inThread(),
    postMessage() {
      throw new Error("not cloneable");
    },
  }))!;
  await expect(refusing.build(tris(), [0, 0, 0])).rejects.toThrow("not cloneable");
  await expect(refusing.build(tris(), [0, 0, 0])).rejects.toThrow("stopped");
  const quiet = startChunkWorker(() => ({ ...inThread(), postMessage() {} }))!;
  const held = quiet.build(tris(), [0, 0, 0]);
  quiet.stop();
  await expect(held).rejects.toThrow("stopped");
});
