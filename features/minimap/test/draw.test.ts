// Overhead street widths in a whole town: the main streets must stand out from the side streets at a disc of 120 px.
import { expect, test } from "bun:test";
import { drawRound, LIGHT, prepare, type Surface } from "../src/draw";
import { lensFor, wholeTown } from "../src/view";

test("in a 5 km town a 14 m street is drawn heavier than an 8 m street, and the 8 m ones are under a pixel", () => {
  const widths: number[] = [];
  const g = new Proxy({} as Surface, {
    get: (_t, name) => (name === "stroke" ? () => widths.push(last) : () => {}),
    set: (_t, name, v) => {
      if (name === "lineWidth") last = v as number;
      return true;
    },
  });
  let last = 0;
  const lens = lensFor(wholeTown({ minE: 0, maxE: 5000, minN: 0, maxN: 5000 }), 120);
  const main = {
    line: [
      [0, 2500],
      [5000, 2500],
    ] as [number, number][],
    width: 14,
  };
  const side = {
    line: [
      [0, 100],
      [5000, 100],
    ] as [number, number][],
    width: 8,
  };
  drawRound(
    g,
    prepare({ roads: [main, side], buildings: [], water: [] }),
    lens,
    LIGHT,
    { x: 60, y: 60, headingRad: 0 },
    true,
  );
  // The first stroke is the water edge; then the streets, narrow first.
  expect(widths[1]).toBeLessThan(1);
  expect(widths[2]).toBeGreaterThan(1);
});
