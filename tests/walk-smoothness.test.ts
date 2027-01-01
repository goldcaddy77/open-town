// The timed walk's verdict: what fails, what passes, and what it says. Pure, so it runs with no browser.
import { expect, test } from "bun:test";
import { judgeWalk, type WalkResult } from "../scripts/walk-smoothness";

const run = (longestFrameMs: number, parts = "ground 180"): WalkResult => ({
  at: "2027-01-01T00:00:00Z",
  url: "http://town.test/a",
  seconds: 12,
  longestFrameMs,
  longestFrameParts: parts,
  fpsSlow: 40,
  fpsMiddle: 58,
});

test("a walk with no baseline passes and says how to save one", () => {
  const v = judgeWalk(run(250), undefined);
  expect(v.ok).toBe(true);
  expect(v.lines.join("\n")).toContain("--set-baseline");
});

test("a longest frame past the baseline fails and names what ran in it", () => {
  const v = judgeWalk(run(250, "ground 180, trees 30"), run(60));
  expect(v.ok).toBe(false);
  expect(v.lines.at(-1)).toContain("FAIL: the longest frame is 250 ms, the baseline is 60 ms");
  expect(v.lines.at(-1)).toContain("ground 180, trees 30");
});

test("the limit is 25% over the baseline, and at least 30 ms over it", () => {
  // 25% of 200 is 50: 250 passes, 251 fails. 30 ms over 60 is 90: 90 passes, 91 fails.
  expect(judgeWalk(run(250), run(200)).ok).toBe(true);
  expect(judgeWalk(run(251), run(200)).ok).toBe(false);
  expect(judgeWalk(run(90), run(60)).ok).toBe(true);
  expect(judgeWalk(run(91), run(60)).ok).toBe(false);
});

test("a run that was better than the baseline passes, and the change since the last run is said", () => {
  const v = judgeWalk(run(50), run(60), run(70));
  expect(v.ok).toBe(true);
  expect(v.lines.join("\n")).toContain("last run: 70 ms, now 50 ms");
});
