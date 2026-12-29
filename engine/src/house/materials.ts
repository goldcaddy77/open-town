// Finishes. A part names a role; a home's `finish` entries give each role its colour. For now a finish is a
// plain colour: `pattern` is carried so textures can come later without changing a call.
import { FINISH_ROLES, type FinishRole } from "@opentown/contracts";

export interface Finish {
  role: FinishRole;
  pattern: string | null;
  /** `#rrggbb`. */
  color: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const FALLBACK: Record<FinishRole, string> = {
  wall: "#e8e4da",
  trim: "#f4f2ec",
  door: "#6b3b2e",
  shutter: "#2f4a3a",
  roof: "#4b4d52",
  foundation: "#8d8a84",
  porch_floor: "#7b6a58",
  railing: "#f4f2ec",
  garage: "#e8e4da",
};

export function finish(role: FinishRole, pattern: string | null, colour: string): Finish {
  return { role, pattern, color: HEX.test(colour) ? colour.toLowerCase() : FALLBACK[role] };
}

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** `#rrggbb` to 0..1 linear channels, as vertex colours are read (the renderer converts back to sRGB). */
export function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [linear(((n >> 16) & 255) / 255), linear(((n >> 8) & 255) / 255), linear((n & 255) / 255)];
}

/**
 * Every role's finish for one home. Roles the home's own `finish` entries leave out are filled from the
 * building's `wall.*`, `trim.color` and `roof.*` values, then from a neutral default.
 */
export function resolveFinishes(
  own: readonly { role: FinishRole; color: string; material?: string | undefined }[],
  building: { wall?: unknown; trim?: unknown; roof?: unknown } = {},
): Record<FinishRole, Finish> {
  const out = {} as Record<FinishRole, Finish>;
  const given = (v: unknown) => (typeof v === "string" ? v : "");
  const fill: Partial<Record<FinishRole, string>> = {
    wall: given(building.wall),
    garage: given(building.wall),
    trim: given(building.trim),
    railing: given(building.trim),
    roof: given(building.roof),
  };
  for (const role of FINISH_ROLES) {
    const f = [...own].reverse().find((x) => x.role === role);
    out[role] = f ? finish(role, f.material ?? null, f.color) : finish(role, null, fill[role] ?? "");
  }
  return out;
}
