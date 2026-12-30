// A town's sky picture: an equirectangular photograph the walk view draws as a still dome.
// It is a town setting (key `sky`), so no picture lives in the repo and a town without it keeps the painted sky.
import { z } from "zod";

export const SKY_SETTING = "sky";

export const SkySetting = z.object({
  /** Where the picture is hosted. It must allow other sites to load it (CORS). */
  image: z.string().url(),
  /** Turns the picture about the vertical axis, in degrees. */
  rotation_deg: z.number().min(-360).max(360).default(0),
  /** A multiplier on the picture's colors; a little over 1 lightens the blue. */
  brightness: z.number().min(0.2).max(2).default(1.1),
  /** The line the credits list shows once the picture is drawn. */
  credit: z.string().min(1).default("Sky photograph: Poly Haven, CC0"),
});
export type SkySetting = z.infer<typeof SkySetting>;

/** Reads a town's settings for its sky. A missing or malformed setting is no sky picture, never an error. */
export function readSkySetting(settings: Record<string, unknown>): SkySetting | null {
  const raw = settings[SKY_SETTING];
  if (raw === undefined || raw === null) return null;
  const r = SkySetting.safeParse(raw);
  return r.success ? r.data : null;
}
