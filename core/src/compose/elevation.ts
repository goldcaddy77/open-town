// An SVG drawing of one side of a building, from a `House`. Pure and deterministic: numbers are
// rounded, parts are drawn in a fixed order, and a part on a party wall is never in the `House`.
import type { FinishRole, House, Part, Side } from "@opentown/contracts";

const PX = 50; // pixels per metre
const MARGIN = 20;
const r = (n: number) => String(Math.round(n * 1000) / 1000);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const DEFAULT: Record<FinishRole, string> = {
  wall: "#d8d2c4",
  trim: "#f4f1ea",
  door: "#4a5a6a",
  shutter: "#3a4a3a",
  roof: "#5a5550",
  foundation: "#9a9a9a",
  porch_floor: "#b0a590",
  railing: "#f4f1ea",
  garage: "#e8e4da",
};

type Placed = Part & { u: number; v: number; w: number; h: number };
const placed = (p: Part): p is Placed =>
  typeof (p as Placed).u === "number" &&
  typeof (p as Placed).w === "number" &&
  typeof (p as Placed).h === "number";

export function elevationSvg(house: House, side: Side, opts: { height_m?: number } = {}): string {
  const W = house.box?.width_m ?? 10;
  const D = house.box?.depth_m ?? 10;
  const length = side === "front" || side === "back" ? W : D;
  const height = opts.height_m ?? 6;
  const homes = house.homes.filter((h) => h.exposed.includes(side) && h.frame);
  const floorOf = new Map(homes.map((h) => [h.home, h.frame?.first_floor_m ?? 0]));
  // Vertical coordinate z: metres above the building base, ground at 0. A part's v runs from its home's first floor.
  const shown = house.parts.filter((p) => {
    if (!placed(p.part) || p.part.side !== side) return false;
    return p.home === undefined || floorOf.has(p.home);
  }) as (House["parts"][number] & { part: Placed })[];
  const z0 = (p: (typeof shown)[number]) =>
    (p.home === undefined ? 0 : (floorOf.get(p.home) ?? 0)) + p.part.v;
  const lowest = Math.min(0, ...shown.map((p) => z0(p)));
  const top = Math.max(
    ...homes.map((h) => (h.frame?.first_floor_m ?? 0) + height),
    height,
    ...shown.map((p) => z0(p) + p.part.h),
  );
  const wpx = length * PX;
  const hpx = (top - lowest) * PX;
  const x = (u: number) => MARGIN + u * PX;
  const y = (z: number) => MARGIN + (top - z) * PX;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${r(wpx + 2 * MARGIN)}" height="${r(hpx + 2 * MARGIN)}" viewBox="0 0 ${r(wpx + 2 * MARGIN)} ${r(hpx + 2 * MARGIN)}" data-side="${side}">`,
  );
  const colourOf = (home: string | undefined, role: FinishRole) =>
    (
      house.parts.find((p) => p.home === home && p.part.kind === "finish" && p.part.role === role)?.part as
        | { color: string }
        | undefined
    )?.color ?? DEFAULT[role];
  const partRect = (p: (typeof shown)[number]) => {
    const part = p.part;
    const role = (part as { finish?: FinishRole }).finish;
    const fill = esc(colourOf(p.home, role ?? "trim"));
    const dash =
      part.kind === "window" || part.kind === "door" || part.kind === "garage_door"
        ? ""
        : ` stroke-dasharray="3 2"`;
    const tone = part.kind === "window" ? "#bcd" : fill;
    return `<rect data-part="${esc(part.id)}" data-kind="${part.kind}" x="${r(x(part.u))}" y="${r(y(z0(p) + part.h))}" width="${r(part.w * PX)}" height="${r(part.h * PX)}" fill="${tone}" stroke="${fill === tone ? "#333" : fill}" stroke-width="2"${dash}/>`;
  };
  // Walls first, so no home's wall paints over another home's parts.
  for (const h of homes) {
    const f = h.frame!;
    const [a, b] =
      side === "front"
        ? [f.u0_m, f.u0_m + f.width_m]
        : side === "back"
          ? [W - f.u0_m - f.width_m, W - f.u0_m]
          : [0, D];
    out.push(
      `<rect data-home="${esc(h.home)}" x="${r(x(a))}" y="${r(y(f.first_floor_m + height))}" width="${r((b - a) * PX)}" height="${r((f.first_floor_m + height) * PX)}" fill="${esc(colourOf(h.home, "wall"))}" stroke="#333" stroke-width="1"/>`,
    );
  }
  for (const h of homes) {
    const mine = shown.filter((p) => p.home === h.home);
    if (!mine.length) continue;
    out.push(`<g data-home="${esc(h.home)}">`, ...mine.map(partRect), `</g>`);
  }
  const whole = shown.filter((p) => p.home === undefined);
  if (whole.length) out.push(`<g data-home="*">`, ...whole.map(partRect), `</g>`);
  out.push(
    `<line x1="0" y1="${r(y(0))}" x2="${r(wpx + 2 * MARGIN)}" y2="${r(y(0))}" stroke="#555" stroke-width="1"/>`,
  );
  out.push(`</svg>`);
  return `${out.join("\n")}\n`;
}
