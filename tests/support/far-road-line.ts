import { type Pinhole, project } from "./picture";

/** The edge-trees camera: eye 10 m before the area's centre, 1.6 m up, pitched 12 degrees, 1000 x 560. */
export const FAR_ROAD_CAMERA: Pinhole = {
  at: { e: -10, n: 0, u: 1.6 },
  yaw_deg: 90,
  pitch_deg: 12,
  vfov_deg: 60,
  width: 1000,
  height: 560,
};

/**
 * Points along the middle line of the far road, which drifts 4 m north over its 170 m. They stop at 150 m: the last
 * row of pixels (388) the road fills completely. The road ends at 170 m inside row 387, which is part lawn.
 */
export const FAR_ROAD_MIDDLE_POINTS: { e: number; n: number; u: number }[] = [];
for (let e = 20; e <= 150; e += 1) FAR_ROAD_MIDDLE_POINTS.push({ e, n: (4 / 170) * e, u: 0.005 });

export function farRoadMiddlePixels(cam: Pinhole = FAR_ROAD_CAMERA) {
  return FAR_ROAD_MIDDLE_POINTS.map((p) => ({ p, at: project(cam, p) }));
}
