// What our adapters need from Open Cambridge's `river/sculling.mjs`, which stays as they wrote it but for one marked change (an optional last argument to `rowQuad`).
export interface Quad {
  x: number;
  y: number;
  heading: number;
  speed: number;
  pace: number;
  rate: number;
  phase: number;
}
export interface RowKeys {
  row?: boolean;
  back?: boolean;
  sprint?: boolean;
  left?: boolean;
  right?: boolean;
}
