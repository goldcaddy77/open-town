// Draws the round map on a 2D surface from outlines already in memory. It never touches the 3D scene, so it
// adds no draw pass; what it draws is cut to what reaches the disc first, so a frame costs by what is in view.
import type { MapShapes } from "@opentown/engine";
import { type Box, boxesMeet, type Lens, northOn, type Pt, project } from "./view";

/** The parts of a 2D context the map uses, so a test can stand in for a real one. */
export type Surface = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "arc"
  | "clip"
  | "fillRect"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "fill"
  | "stroke"
  | "fillText"
  | "clearRect"
  | "setTransform"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "lineJoin"
  | "lineCap"
  | "font"
  | "textAlign"
  | "textBaseline"
>;

/** The map's colours: the ground, street, building and water colours of the full map's own scene. */
export interface Palette {
  ground: string;
  /** The ground beyond the town's outline, seen overhead: paler than the town's own. */
  outside: string;
  road: string;
  building: string;
  water: string;
  /** The mark for you, and the ring's letter at north. */
  mark: string;
  ring: string;
  ink: string;
}

export const LIGHT: Palette = {
  ground: "#7c9a5a",
  outside: "#dbe3cf",
  road: "#8d8b86",
  building: "#b9b3a8",
  water: "#6f9fc2",
  mark: "#2f6b4f",
  ring: "#ffffff",
  ink: "#1d2226",
};
export const DARK: Palette = {
  ground: "#3e4d2f",
  outside: "#596a47",
  road: "#474644",
  building: "#5d5a55",
  water: "#34506a",
  mark: "#7cc4a0",
  ring: "#3b4044",
  ink: "#eceff0",
};

interface Shape {
  pts: Pt[];
  box: Box;
}
interface Road extends Shape {
  width: number;
}

/** The shapes with their boxes taken once, so each frame can skip what is far without looking at a point. */
export interface Prepared {
  /** The town's outline, one shape for each part; empty when the town has none. */
  outline: Shape[];
  roads: Road[];
  buildings: Shape[];
  water: Shape[];
}

const boxOf = (pts: readonly Pt[]): Box => {
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (const p of pts) {
    if (p[0] < a) a = p[0];
    if (p[0] > c) c = p[0];
    if (p[1] < b) b = p[1];
    if (p[1] > d) d = p[1];
  }
  return [a, b, c, d];
};

export function prepare(shapes: MapShapes, outline: readonly (readonly Pt[])[] = []): Prepared {
  const shape = (pts: Pt[]): Shape => ({ pts, box: boxOf(pts) });
  return {
    outline: outline.filter((r) => r.length > 2).map((r) => shape([...r])),
    roads: shapes.roads.filter((r) => r.line.length > 1).map((r) => ({ ...shape(r.line), width: r.width })),
    buildings: shapes.buildings.filter((r) => r.length > 2).map(shape),
    water: shapes.water.filter((r) => r.length > 2).map(shape),
  };
}

const THIN_PX = 1;
const EDGE_PX = 2;
/** Overhead a street is shown this many times wider than its true width, so the main streets read on a disc of 120 px. */
const WHOLE_ROAD_BOOST = 3;
/** Whole town, when even the boosted width is under a pixel: the widest streets (at least this share of the widest) get MAIN_PX, the rest SIDE_PX. */
const MAIN_SHARE = 0.75;
const MAIN_PX = 1.25;
const SIDE_PX = 0.3;

/**
 * Draws the map for one lens. `mark` is where you stand on the disc: the middle while walking. With `whole`, the town's
 * outline is filled with the town's ground and what lies beyond it is the paler ground; walking has no outline.
 */
export function drawRound(
  g: Surface,
  data: Prepared,
  lens: Lens,
  palette: Palette,
  mark: { x: number; y: number; headingRad: number },
  whole = false,
): void {
  const { cx, cy, rimPx, k } = lens;
  const size = rimPx * 2;
  g.clearRect(0, 0, size, size);
  g.save();
  g.beginPath();
  g.arc(cx, cy, rimPx, 0, Math.PI * 2);
  g.clip();
  const outlined = whole && data.outline.length > 0;
  g.fillStyle = outlined ? palette.outside : palette.ground;
  g.fillRect(0, 0, size, size);

  const p: Pt = [0, 0];
  const trace = (pts: readonly Pt[], close: boolean) => {
    project(lens, pts[0]![0], pts[0]![1], p);
    g.moveTo(p[0], p[1]);
    for (let i = 1; i < pts.length; i++) {
      project(lens, pts[i]![0], pts[i]![1], p);
      g.lineTo(p[0], p[1]);
    }
    if (close) g.closePath();
  };
  // Too small to see as a shape: under a pixel across.
  const seen = (s: Shape) =>
    boxesMeet(s.box, lens.box) && Math.max(s.box[2] - s.box[0], s.box[3] - s.box[1]) * k >= THIN_PX;

  if (outlined) {
    g.fillStyle = palette.ground;
    g.beginPath();
    for (const o of data.outline) trace(o.pts, true);
    g.fill();
  }

  g.fillStyle = palette.water;
  g.beginPath();
  for (const w of data.water) if (boxesMeet(w.box, lens.box)) trace(w.pts, true);
  g.fill();
  // A pond under a pixel across is still a dot: its edge is stroked as a street is.
  if (whole) {
    g.strokeStyle = palette.water;
    g.lineWidth = THIN_PX;
    g.beginPath();
    for (const w of data.water) if (boxesMeet(w.box, lens.box)) trace(w.pts, true);
    g.stroke();
  }

  // Roads of one width on screen are one path, stroked once.
  const byWidth = new Map<number, Road[]>();
  let widest = 0;
  if (whole) for (const r of data.roads) if (boxesMeet(r.box, lens.box) && r.width > widest) widest = r.width;
  for (const r of data.roads) {
    if (!boxesMeet(r.box, lens.box)) continue;
    let w = Math.round(r.width * k * (whole ? WHOLE_ROAD_BOOST : 1) * 2) / 2;
    if (whole && w < THIN_PX) {
      // Too fine to keep its own width at town scale: the widest streets stay visible, the rest fall to a hairline so
      // the ground shows between them.
      w = r.width >= widest * MAIN_SHARE ? MAIN_PX : SIDE_PX;
    } else w = Math.max(THIN_PX, w);
    const list = byWidth.get(w);
    if (list) list.push(r);
    else byWidth.set(w, [r]);
  }
  g.strokeStyle = palette.road;
  g.lineJoin = "round";
  g.lineCap = "round";
  // Narrow first, so the wider streets lie on top.
  for (const [w, list] of [...byWidth].sort((a, b) => a[0] - b[0])) {
    g.lineWidth = w;
    g.beginPath();
    for (const r of list) trace(r.pts, false);
    g.stroke();
  }

  g.fillStyle = palette.building;
  g.beginPath();
  for (const b of data.buildings) if (seen(b)) trace(b.pts, true);
  g.fill();
  g.restore();

  // The ring, the letter at north, then the mark for you.
  g.strokeStyle = palette.ring;
  g.lineWidth = EDGE_PX;
  g.beginPath();
  g.arc(cx, cy, rimPx - EDGE_PX / 2, 0, Math.PI * 2);
  g.stroke();
  const [nx, ny] = northOn(lens, rimPx - 10);
  g.fillStyle = palette.ink;
  g.font = "600 11px system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("N", nx, ny);
  drawMark(g, mark, palette);
}

/** A dot with a pointer that says which way you face. */
function drawMark(g: Surface, m: { x: number; y: number; headingRad: number }, palette: Palette): void {
  const s = Math.sin(m.headingRad);
  const c = Math.cos(m.headingRad);
  // The pointer's tip and its two back corners, turned to the heading (up the disc at 0).
  const at = (fx: number, fy: number): Pt => [m.x + fx * c - fy * s, m.y + fx * s + fy * c];
  g.fillStyle = palette.mark;
  g.strokeStyle = palette.ring;
  g.lineWidth = 1.5;
  g.lineJoin = "round";
  const tip = at(0, -9);
  const left = at(-5.5, 4);
  const right = at(5.5, 4);
  g.beginPath();
  g.moveTo(tip[0], tip[1]);
  g.lineTo(right[0], right[1]);
  g.lineTo(left[0], left[1]);
  g.closePath();
  g.fill();
  g.stroke();
}
