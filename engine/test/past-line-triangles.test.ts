// A road carried on past the town line adds few triangles to any view: a town's rough and middle levels with and
// without a 500 m highway stretch, drawn the way the streamed town draws them (roads laid on the land).
import { expect, test } from "bun:test";
import { decodeBinary, packLook } from "@opentown/contracts";
import { compilePyramid, numericIds, type PyramidFeature } from "../../core/src/publish/lod";
import { trianglesOf } from "../src/streaming/tile-triangles";

const LOOK = packLook({
  roof: "gable",
  ridge_deg: 90,
  wall: [200, 60, 50],
  roofColor: [96, 96, 64],
  guessed: false,
});

/** A built superchunk: 20 x 20 houses on 25 m x 30 m lots, and a street along each row. */
function town(far: boolean): PyramidFeature[] {
  const out: PyramidFeature[] = [];
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 20; j++) {
      const [e, n] = [10 + i * 25, 10 + j * 30];
      out.push({
        id: `h-${i}-${j}`,
        cls: "building",
        facade: { floors: 2, ...LOOK },
        states: [
          {
            born_seq: 0,
            parts: [
              [
                [e, n],
                [e + 12, n],
                [e + 12, n + 10],
                [e, n + 10],
              ],
            ],
            z: 20,
            top: 27,
          },
        ],
      });
    }
  for (let j = 0; j < 20; j++)
    out.push({
      id: `street-${j}`,
      cls: "road",
      facade: { uv_cm: 700 },
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [0, 25 + j * 30],
              [500, 25 + j * 30],
            ],
          ],
          z: 20,
          ...(far && j === 10
            ? {
                far: [
                  [
                    [500.01, 25 + j * 30],
                    [800, 40 + j * 30],
                    [1000, 40 + j * 30],
                  ] as [number, number][],
                ],
              }
            : {}),
        },
      ],
    });
  return out;
}

const trianglesIn = (far: boolean): number => {
  const features = town(far);
  const blobs = compilePyramid({
    features,
    groundAt: () => 20,
    ids: numericIds(features.map((f) => f.id)),
    epochStarts: [],
  });
  let n = 0;
  for (const b of blobs.filter((x) => x.role === "lod1" || x.role === "lod2" || x.role === "far"))
    n += trianglesOf(decodeBinary(b.bytes), () => 20).tris.position.length / 9;
  return n;
};

test("a highway stretch past the town line adds at most 2% to the triangles of the rough and middle levels", () => {
  const [without, withFar] = [trianglesIn(false), trianglesIn(true)];
  expect(withFar).toBeGreaterThan(without);
  expect(withFar / without - 1).toBeLessThanOrEqual(0.02);
});
