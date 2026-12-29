import { expect, test } from "bun:test";
import { estimateDoors } from "../src/estimators/entrances";
import { ringCentre, roadBearing, snapFront } from "../src/estimators/front";

type Pt = [number, number];
const turn = (ring: Pt[], deg: number): Pt[] => {
  const a = (deg * Math.PI) / 180;
  return ring.map(([x, y]) => [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)]);
};
const rect = (w: number, d: number): Pt[] => [
  [-w / 2, -d / 2],
  [w / 2, -d / 2],
  [w / 2, d / 2],
  [-w / 2, d / 2],
  [-w / 2, -d / 2],
];
const near = (a: number, b: number, tol = 0.5) => Math.abs(((a - b + 540) % 360) - 180) <= tol;

test("a house turned 30 degrees to a diagonal road fronts its own wall", () => {
  // The road runs north-east to south-west, south-east of the house; the house is turned 30 degrees.
  const ring = turn(rect(12, 8), -15); // front wall faces 165, road bears 135: a true 30 degrees off
  const road = {
    line: [
      [-30, -50],
      [50, 30],
    ] as Pt[],
  };
  const raw = roadBearing(ringCentre(ring), [road])!;
  expect(near(raw, 135)).toBe(true);
  const front = snapFront(ring, raw)!;
  expect(near(front, 165, 0.5)).toBe(true);
});

test("a deep house turned 30 degrees keeps its short front over the longer side wall", () => {
  const ring = turn(rect(8, 14), -15);
  expect(near(snapFront(ring, 135)!, 165, 0.5)).toBe(true);
});

test("the front is the outward normal, so a flat front beats angled back walls", () => {
  const house: Pt[] = [
    [-5, 0],
    [5, 0],
    [5, 8],
    [0, 12],
    [-5, 8],
  ];
  expect(snapFront(house, 180)).toBe(180);
  expect(snapFront(house.slice().reverse(), 180)).toBe(180);
});

test("a gentle curve does not chain into one wall", () => {
  const ring: Pt[] = [];
  for (let i = 0; i < 120; i++)
    ring.push([10 * Math.cos((i * Math.PI * 2) / 120), 10 * Math.sin((i * Math.PI * 2) / 120)]);
  expect(snapFront(ring, 90)).not.toBeNull();
});

test("the longest wall wins over the shorter one facing the road", () => {
  const ring = rect(14, 6); // long walls face north and south
  expect(snapFront(ring, 200)).toBe(180);
  expect(snapFront(ring, 100)).toBe(90); // only the short east wall is within 60 degrees of east
});

test("an L-shaped house picks the long wall on its own street", () => {
  const L: Pt[] = [
    [0, 0],
    [14, 0],
    [14, 5],
    [5, 5],
    [5, 12],
    [0, 12],
    [0, 0],
  ];
  expect(snapFront(L, 180)).toBe(180); // south wall, 14 m
  expect(snapFront(L, 270)).toBe(270); // west wall, 12 m
  expect(snapFront(L.slice().reverse(), 180)).toBe(180); // either winding
});

test("a corner house takes the wall on the street it is nearest", () => {
  const ring = rect(10, 10);
  const south = roadBearing(
    [0, 0],
    [
      {
        line: [
          [-30, -7],
          [30, -7],
        ],
      },
      {
        line: [
          [12, -30],
          [12, 30],
        ],
      },
    ],
  )!;
  expect(near(south, 180)).toBe(true);
  expect(snapFront(ring, south)).toBe(180);
  const east = roadBearing(
    [0, 0],
    [
      {
        line: [
          [-30, -12],
          [30, -12],
        ],
      },
      {
        line: [
          [7, -30],
          [7, 30],
        ],
      },
    ],
  )!;
  expect(snapFront(ring, east)).toBe(90);
});

test("no wall facing the road leaves the raw bearing to the caller", () => {
  expect(
    snapFront(
      [
        [0, 0],
        [1, 0],
        [0, 0],
      ],
      0,
    ),
  ).toBeNull();
});

test("doors start on the snapped front wall", () => {
  const ring = turn(rect(12, 8), -30);
  const front = snapFront(ring, 135)!;
  const [door] = estimateDoors({
    ring,
    front_bearing_deg: front,
    homes: [],
    others: [],
    roads: [],
    foundation_m: 0.4,
  });
  expect(near(door!.bearing_deg, front, 0.6)).toBe(true);
});
