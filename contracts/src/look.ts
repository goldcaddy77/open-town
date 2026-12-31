// What the rough (LOD 2) file says about a building's look, packed into the facade bytes the format already has:
// no new field and no new version. Roof shape and colours are only read from a LOD 2 building; a road, a canopy
// and a pond are told apart by their flag bits (`FLAG_GRADE_SEPARATED`, `FLAG_CANOPY`, `FLAG_WATER`).
//
//   flags       0x10 colours are a guess, 0x0C roof shape (see ROOF_SHAPES), 0x03 spare
//   window_cols ridge direction, 0 to 255 for 0 to 180 degrees clockwise from north
//   window_rows roof colour, RGB 3-3-2
//   uv_cm       wall colour, RGB 5-6-5

/** A body of water: a level polygon. */
export const FLAG_WATER = 0x20;
/** The colours of this building are the town's palette pick, not a known colour. */
export const FLAG_COLOR_GUESSED = 0x10;
export const FLAG_ROOF_SHAPE_MASK = 0x0c;
export const ROOF_SHAPES = ["flat", "gable", "hip", "shed"] as const;
export type RoofShape = (typeof ROOF_SHAPES)[number];

export interface Look {
  roof: RoofShape;
  /** Ridge direction, degrees from north, 0 up to 180. */
  ridge_deg: number;
  wall: [number, number, number];
  roofColor: [number, number, number];
  guessed: boolean;
}

export const FLAG_BUILDING_LOOK_MASK = FLAG_COLOR_GUESSED | FLAG_ROOF_SHAPE_MASK;

/** `#rrggbb` as three bytes, or null for anything else. */
export function parseHex(color: unknown): [number, number, number] | null {
  if (typeof color !== "string") return null;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null;
}

const to565 = ([r, g, b]: [number, number, number]) => ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
const from565 = (v: number): [number, number, number] => {
  const r = (v >> 11) & 31;
  const g = (v >> 5) & 63;
  const b = v & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
};
const to332 = ([r, g, b]: [number, number, number]) => ((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6);
const from332 = (v: number): [number, number, number] => {
  const r = (v >> 5) & 7;
  const g = (v >> 2) & 7;
  const b = v & 3;
  return [(r << 5) | (r << 2) | (r >> 1), (g << 5) | (g << 2) | (g >> 1), (b << 6) | (b << 4) | (b << 2) | b];
};

/** A look as the facade fields it is written to. */
export function packLook(look: Look): {
  flags: number;
  window_cols: number;
  window_rows: number;
  uv_cm: number;
} {
  const ridge = ((look.ridge_deg % 180) + 180) % 180;
  return {
    flags: (look.guessed ? FLAG_COLOR_GUESSED : 0) | (ROOF_SHAPES.indexOf(look.roof) << 2),
    window_cols: Math.min(255, Math.round((ridge / 180) * 256) % 256),
    window_rows: to332(look.roofColor),
    uv_cm: to565(look.wall),
  };
}

export function unpackLook(f: {
  flags: number;
  window_cols: number;
  window_rows: number;
  uv_cm: number;
}): Look {
  return {
    roof: ROOF_SHAPES[(f.flags & FLAG_ROOF_SHAPE_MASK) >> 2]!,
    ridge_deg: (f.window_cols / 256) * 180,
    wall: from565(f.uv_cm),
    roofColor: from332(f.window_rows),
    guessed: (f.flags & FLAG_COLOR_GUESSED) !== 0,
  };
}
