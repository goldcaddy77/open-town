// The seam that lets only the newest walking ground step go on. `createViewer` cannot be opened here, so the seam is
// proved with the same `runSlices` the viewer feeds it to, at both ways a run is stopped.
import { expect, test } from "bun:test";
import { runSlices } from "../oc/slices.mjs";
import { latestRun } from "../src/latest-run";

/** A run of `n` steps that records how far it got and whether it was closed. */
function steps(n: number, log: { done: number; closed: boolean }) {
  return (function* () {
    try {
      for (let i = 0; i < n; i++) {
        log.done++;
        yield;
      }
      return true;
    } finally {
      log.closed = true;
    }
  })();
}
const now = () => Promise.resolve();

test("a newer walking step stops the one still running, and only the newer one finishes", async () => {
  const guard = latestRun();
  const a = { done: 0, closed: false };
  const b = { done: 0, closed: false };
  const first = guard.begin();
  const ran = runSlices(steps(5, a), first, now, -1);
  const second = guard.begin();
  const newer = runSlices(steps(5, b), second, now, -1);
  expect(first()).toBe(false);
  expect(await ran).toBeUndefined();
  expect(await newer).toBe(true);
  expect(a.done).toBeLessThan(5);
  expect(a.closed).toBe(true);
  expect(b.done).toBe(5);
});

test("cancelling all (a settle or a reset) stops the running step and starts none", async () => {
  const guard = latestRun();
  const a = { done: 0, closed: false };
  const run = runSlices(steps(5, a), guard.begin(), now, -1);
  guard.cancelAll();
  expect(await run).toBeUndefined();
  expect(a.done).toBeLessThan(5);
  expect(a.closed).toBe(true);
  // A step begun after the cancel is the current one again.
  const after = guard.begin();
  expect(after()).toBe(true);
  guard.cancelAll();
  expect(after()).toBe(false);
});
