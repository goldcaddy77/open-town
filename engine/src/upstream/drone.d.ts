// What our adapters need from Open Cambridge's `viewer/drone.mjs`, which stays as they wrote it.
export interface DroneBody {
  x: number;
  y: number;
  z: number;
  yaw: number;
  landed: boolean;
}
export interface DroneSticks {
  climb: number;
  turn: number;
  ahead: number;
  side: number;
  sport: boolean;
}
