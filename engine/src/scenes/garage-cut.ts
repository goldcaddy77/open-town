// The `garage-cut` scene: an invented house whose driveway slopes down to a garage under it. Pure data
// and rules, no three.js and no database: the same input builds the same triangles. Metres, east/north.
import type { House } from "@opentown/contracts";
import { planDriveway } from "../driveway";
import { Ground, type Pt } from "../ground";
import { buildHouse, type HouseBuilt } from "../house/build";
import type { V2 } from "../house/frame";

/** A 12 by 8 m house, its front on the north wall, the street to the north. */
export const GARAGE_CUT_RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
export const GARAGE_CUT_FIRST_FLOOR_M = 0.5;
export const GARAGE_CUT_DROP_M = 2.4;
export const GARAGE_CUT_ROAD: Pt[] = [
  [-5, 20],
  [20, 20],
];
/** The drive: 10 m long, 3.6 m wide, wider than the door by 0.6 m each side. */
export const GARAGE_CUT_DRIVE: Pt[] = [
  [6, 8],
  [9.6, 8],
  [9.6, 18],
  [6, 18],
];
const DOOR = { u: 3, w: 2.4, h: 2.1 };

export interface GarageCutScene {
  ground: Ground;
  house: HouseBuilt;
  /** The garage door's corners on the wall: east, north and height above the base, metres. */
  door: { left: [number, number, number]; right: [number, number, number]; sill_m: number; head_m: number };
  /** Where the drive meets the street, and where it meets the house. */
  street_end: Pt;
  house_end: Pt;
}

export function garageCutScene(): GarageCutScene {
  const plan = planDriveway(GARAGE_CUT_DRIVE, { kind: "cut", garage_drop_m: GARAGE_CUT_DROP_M }, [
    GARAGE_CUT_ROAD,
  ]);
  if (!plan.cut) throw new Error(`garage-cut: ${plan.problem ?? "no cut"}`);
  const ground = new Ground({ cuts: [plan.cut] });
  // The door's sill is the cut's floor at the house end: first floor level plus `v`.
  const v = -GARAGE_CUT_DROP_M - GARAGE_CUT_FIRST_FLOOR_M;
  const house = buildHouse({
    ring: GARAGE_CUT_RING,
    bearing_deg: 0,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: GARAGE_CUT_FIRST_FLOOR_M } },
    wall_height_m: 5,
    house: {
      v: 1,
      homes: [
        { home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] },
      ],
      parts: [
        {
          part: {
            kind: "garage_door",
            id: "front.g1",
            side: "front",
            ...DOOR,
            v,
            panels: 4,
            glass_row: false,
            finish: "garage",
          },
          p: ["seen", "high", null, "own"],
          home: "a",
        },
      ],
      issues: [],
    } as unknown as House,
  });
  if (!house) throw new Error("garage-cut: the house did not build");
  const sill = GARAGE_CUT_FIRST_FLOOR_M + v;
  // u runs from the street's left, so on a north front it runs east to west.
  const east = (u: number) => 12 - u;
  return {
    ground,
    house,
    door: {
      left: [east(DOOR.u + DOOR.w), 8, sill],
      right: [east(DOOR.u), 8, sill],
      sill_m: sill,
      head_m: sill + DOOR.h,
    },
    street_end: plan.cut.from,
    house_end: plan.cut.to,
  };
}
