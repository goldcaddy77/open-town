/**
 * The far street pictures' camera: just north of the north sidewalk, east of the row and west of the cross street, looking
 * west-northwest along it with a narrow lens, so the four houses stand one behind another, the neighbours stand behind
 * all four, and no carriageway is in the frame (tests/guards/far-street.test.ts projects them to hold that).
 */
export const FAR_STREET = {
  /** Metres north of the road's middle line: just past the sidewalk's outer edge (5.7 m); the carriageway ends at 3.75 m. */
  eyeNorthM: 5.9,
  /** Metres east of the four houses' middle. */
  eastOfMiddleM: 53,
  yaw_deg: 298,
  pitch_deg: 4,
  vfov_deg: 30,
  width: 1000,
  height: 560,
  /** Metres above the ground. */
  eyeHeightM: 1.6,
};
