// What our adapters need from Open Cambridge's `viewer/bike.mjs`, which stays as they wrote it.
export interface BikeState {
  speed: number;
  steer: number;
  lean: number;
  phase: number;
}
export interface BikeStep {
  state: BikeState;
  x: number;
  y: number;
  yaw: number;
  moved: number;
  mph?: number;
}
