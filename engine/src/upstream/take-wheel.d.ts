// What our adapters need from Open Cambridge's `viewer/take-wheel.mjs`, which stays as they wrote it.
export interface CarBody {
  x: number;
  y: number;
  heading: number;
  speed: number;
}
export interface CarInput {
  gas?: boolean;
  brake?: boolean;
  left?: boolean;
  right?: boolean;
  boost?: boolean;
}
