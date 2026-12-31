import { expect, test } from "bun:test";
import { farRoadMiddlePixels } from "../support/far-road-line";

test("the far road's sample points are all in view, on full road rows, and spread over many pixels", () => {
  const pixels = farRoadMiddlePixels();
  const seen = new Set<string>();
  for (const { p, at } of pixels) {
    expect(at, `e=${p.e} is in front of the camera`).not.toBeNull();
    expect(at!.y, `e=${p.e} is on a row the road fills`).toBeGreaterThanOrEqual(388);
    seen.add(`${at!.x},${at!.y}`);
  }
  expect(seen.size).toBeGreaterThan(15);
});
