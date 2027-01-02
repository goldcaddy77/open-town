// The step rule at the water's edge: land stops, water lets go, a way over water is walked end to end.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { Ground } from "../src/ground";
import { roadWays } from "../src/recipes/ribbon";
import { stepAshore } from "../src/water-edge";
import { Way } from "../src/way";

type Pt = [number, number];
/** A pond: water where east is above 0 and |north| under 100. */
const pond = (e: number, n: number) => e > 0 && Math.abs(n) < 100;

const walk = (
  isWater: (e: number, n: number) => boolean,
  from: Pt,
  de: number,
  dn: number,
  steps: number,
): Pt => {
  let at = from;
  for (let i = 0; i < steps; i++)
    at = stepAshore(isWater, (a, b) => [at[0] + a, at[1] + b], at[0], at[1], de, dn);
  return at;
};

const deck = (straight: boolean) =>
  new Ground({
    ways: [
      new Way(
        {
          line: [
            [-50, 0],
            [50, 0],
          ],
          half: 3.5,
          left: 5,
          right: 5,
          crown_m: 0,
          straight,
        },
        () => 0,
      ),
    ],
  });

test("a walker at the shore stops on land, and slantwise follows the shore", () => {
  expect(walk(pond, [-10, 0], 1, 0, 50)).toEqual([0, 0]);
  const [e, n] = walk(pond, [-10, 0], 1, 1, 50);
  expect(e).toBe(0);
  expect(n).toBe(50);
});

test("a walker put on the water walks off it", () => {
  const [e] = walk(pond, [30, 0], -1, 0, 60);
  expect(e).toBe(-30);
  expect(pond(e, 0)).toBe(false);
});

test.each([false, true])("a road over the water (bridge: %p) is walked from end to end", (straight) => {
  const g = deck(straight);
  const isWater = (e: number, n: number) => pond(e, n) && !g.onWay(e, n);
  expect(walk(isWater, [-40, 0], 1, 0, 80)).toEqual([40, 0]);
  // Off the deck the water still stops it.
  expect(walk(isWater, [-40, 10], 1, 0, 80)).toEqual([0, 10]);
});

/** A road and a bridge deck over the pond, built as the viewer builds them in a town with no ground heights. */
test.each([
  false,
  true,
])("a town with no heights: its roads (bridge: %p), built on a flat base, are walked over the water", (bridge) => {
  const frame = projector({ lon: 12, lat: 48, h_m: 0 });
  const f = {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: [
        [-50, 0],
        [-20, 0],
        [20, 0],
        [50, 0],
      ].map(([e, n]) => frame.toLonLat(e!, n!, 0).slice(0, 2)),
    },
    properties: { _id: "r", "road.surface_width_m": 7, ...(bridge ? { "road.bridge": true } : {}) },
  } as unknown as ChunkFeature;
  const ways = roadWays([f], { recipe: "ribbon" } as never, frame, () => 0, 0);
  const g = new Ground();
  g.addWayStrips([...ways.values()]);
  // They shape nothing: the ground stays whole and flat.
  expect(g.ways).toHaveLength(0);
  const isWater = (e: number, n: number) => pond(e, n) && !g.onWay(e, n);
  expect(walk(isWater, [-40, 0], 1, 0, 80)).toEqual([40, 0]);
  expect(walk(isWater, [-40, 10], 1, 0, 80)).toEqual([0, 10]);
});
