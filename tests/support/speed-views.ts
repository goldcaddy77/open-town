// The speed check's three fixed camera views, kept apart from the browser code so a plain test can read them.
/** Three fixed views on the invented town: along its street, back the other way from the far end, and up high looking down. */
export const VIEWS: Record<string, { e: number; u: number; yaw_deg: number; pitch_deg: number }> = {
  street: { e: -150, u: 1.6, yaw_deg: 90, pitch_deg: 2 },
  back: { e: -15, u: 1.6, yaw_deg: 270, pitch_deg: 2 },
  above: { e: -150, u: 30, yaw_deg: 90, pitch_deg: -30 },
};
