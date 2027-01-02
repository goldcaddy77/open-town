import { expect, test } from "bun:test";
import {
  baseFeatureId,
  buttonModes,
  entersAtStartPoint,
  START_RADIUS_M,
  startPointNear,
  startPointsFor,
  startPointsOf,
  useNowOrAfterLoad,
} from "../src/start-points";

const toLocal = (lon: number, lat: number): [number, number] => [lon * 100, lat * 100];

test("a town's data lists where a mode starts, with the defaults filled in", () => {
  const pts = startPointsOf(
    "row",
    {
      "row.start_points": [
        { lon: 1, lat: 2, label: "Row", yaw_deg: 90, radius_m: 20 },
        { lon: 3, lat: 4 },
      ],
    },
    toLocal,
  );
  expect(pts).toEqual([
    { featureId: "row", label: "Row", e: 100, n: 200, yaw_deg: 90, radius_m: 20 },
    { featureId: "row", label: "Row", e: 300, n: 400, yaw_deg: 0, radius_m: START_RADIUS_M },
  ]);
});

test("nothing listed, a wrong shape, or an entry with no position gives no start point", () => {
  expect(startPointsOf("row", {}, toLocal)).toEqual([]);
  expect(startPointsOf("row", { "row.start_points": "dock" }, toLocal)).toEqual([]);
  expect(
    startPointsOf(
      "row",
      { "row.start_points": [null, 4, { lon: 1 }, { lon: "1", lat: 2 }, { lon: NaN, lat: 1 }] },
      toLocal,
    ),
  ).toEqual([]);
  expect(startPointsOf("row", { "other.start_points": [{ lon: 1, lat: 2 }] }, toLocal)).toEqual([]);
  expect(
    startPointsOf("row", { "row.start_points": [{ lon: 1, lat: 2, radius_m: -3 }] }, toLocal)[0]?.radius_m,
  ).toBe(START_RADIUS_M);
});

test("a walker is offered the nearest start point within its radius, and none outside", () => {
  const pts = startPointsOf(
    "row",
    {
      "row.start_points": [
        { lon: 0, lat: 0, radius_m: 10 },
        { lon: 0.3, lat: 0, radius_m: 10 },
      ],
    },
    toLocal,
  );
  expect(startPointNear(pts, 0, 0)).toBe(pts[0]!);
  expect(startPointNear(pts, 10, 0)).toBe(pts[0]!);
  expect(startPointNear(pts, 10.01, 0)).toBeNull();
  expect(startPointNear(pts, 25, 0)).toBe(pts[1]!);
  expect(startPointNear([], 0, 0)).toBeNull();
});

test("the base mode is walk whatever order the published list is in, else the first listed", () => {
  expect(baseFeatureId(["row", "walk"])).toBe("walk");
  expect(baseFeatureId(["walk", "row"])).toBe("walk");
  expect(baseFeatureId(["row"])).toBe("row");
  expect(baseFeatureId([])).toBeUndefined();
  // A panel (the round map) is never the base mode, even listed first or alone.
  expect(baseFeatureId(["minimap", "row"])).toBe("row");
  expect(baseFeatureId(["minimap"])).toBeUndefined();
});

test("a streamed area offers no start point, and the base mode never starts from one", () => {
  const settings = { "row.start_points": [{ lon: 1, lat: 2 }], "walk.start_points": [{ lon: 3, lat: 4 }] };
  expect(startPointsFor(true, ["walk", "row"], "walk", settings, toLocal)).toEqual([]);
  const whole = startPointsFor(false, ["walk", "row"], "walk", settings, toLocal);
  expect(whole.map((p) => p.featureId)).toEqual(["row"]);
});

test("a button or ?go= is offered for the drone, never for a mode that starts at a start point (row)", () => {
  const enabled = ["drone", "row", "walk"];
  expect(buttonModes(enabled, "walk", {})).toEqual(["drone"]);
  // A mode the town gives start points for is one too, whatever its name.
  expect(buttonModes([...enabled, "bike"], "walk", { "bike.start_points": [] })).toEqual(["drone"]);
  expect(entersAtStartPoint("drone", {})).toBe(false);
  expect(entersAtStartPoint("row", {})).toBe(true);
});

test("a mode already made is used in the same call, a new one after its code loads", async () => {
  const used: string[] = [];
  expect(
    useNowOrAfterLoad(
      "walk",
      async () => "x",
      (v) => used.push(v),
    ),
  ).toBeUndefined();
  expect(used).toEqual(["walk"]);
  const p = useNowOrAfterLoad<string>(
    null,
    async () => "drone",
    (v) => used.push(v),
  );
  expect(used).toEqual(["walk"]);
  await p;
  expect(used).toEqual(["walk", "drone"]);
});
