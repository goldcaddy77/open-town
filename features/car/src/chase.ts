// The camera that follows the car: Open Cambridge's own (`viewer/ride-camera.js`, `frameRide` and `rideHeading`),
// which counts in its own length unit. It is given the pose in that unit and a stand-in camera, and what it
// sets on the stand-in is turned to metres for ours.
import { frameRide, rideHeading } from "../../../viewer/ride-camera.js";
import { THEIR_UNIT_M } from "./drive";

export { rideHeading };

/** Where the camera goes and what it looks at, in metres. */
export interface Chase {
  position: [number, number, number];
  target: [number, number, number];
}

/** The chase view of a car at (e, n) with its base at height `u`, behind it along `yaw` (radians clockwise from north). */
export function chase(e: number, n: number, u: number, yaw: number): Chase {
  const out: Chase = { position: [0, 0, 0], target: [0, 0, 0] };
  const scale = (v: number) => v * THEIR_UNIT_M;
  const stand = {
    setViewOffset() {},
    position: {
      set(x: number, y: number, z: number) {
        out.position = [scale(x), scale(y), scale(z)];
      },
    },
    lookAt(x: number, y: number, z: number) {
      out.target = [scale(x), scale(y), scale(z)];
    },
  };
  frameRide(
    stand,
    {
      pose: { at: [e / THEIR_UNIT_M, n / THEIR_UNIT_M], lift: u / THEIR_UNIT_M },
      yaw,
      orbit: 0,
      elevation: 0,
      zoom: 1,
      rail: false,
    },
    null,
    1,
    1,
  );
  return out;
}
