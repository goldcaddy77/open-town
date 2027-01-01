// The round map: a small disc in the bottom right corner that shows the 200 m round you and turns as you turn,
// with north marked. Tap it and the town is seen from above where you stand; overhead it shows the whole town,
// north up, with a mark at the middle of the screen. It draws with the 2D surface the page gives it, from the
// outlines the viewer already holds, so it adds no 3D pass, and only when you moved or turned enough to see it.
// A drag that starts on it turns the view like anywhere else: the input layer tells a drag from a tap.
// Nothing in it names a place: the outlines come from the town's own layers.
import { defineFeature } from "@opentown/engine";
import { ROUND_SIZE_PX, radiusFrom } from "./config";
import { DARK, drawRound, LIGHT, type Prepared, prepare, type Surface } from "./draw";
import { lensFor, needsDraw, project, type Shown, wholeTown } from "./view";

export default defineFeature({
  id: "minimap",
  kind: "panel",
  title: "Round map",
  setup(ctx) {
    const surface = ctx.map.surface;
    const radiusM = radiusFrom(ctx.town.settings);
    let g: Surface | null = null;
    let shown: Shown | null = null;
    let data: Prepared | null = null;
    let dataRevision = -1;
    return {
      enter() {
        if (!surface) return;
        // The picture is drawn at the screen's own sharpness, in CSS pixels.
        const ratio = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
        surface.width = Math.round(ROUND_SIZE_PX * ratio);
        surface.height = Math.round(ROUND_SIZE_PX * ratio);
        g = surface.getContext("2d");
        g?.setTransform(ratio, 0, 0, ratio, 0, 0);
      },
      update() {
        if (!g) return false;
        // A tap while walking opens the overhead view above where the walker stands; overhead it does nothing.
        const taps = ctx.map.tapped();
        if (taps > 0 && ctx.map.view() === "street") ctx.map.openOverhead();
        const whole = ctx.map.view() === "map";
        const focus = ctx.map.focus();
        const look = whole
          ? wholeTown(ctx.map.extent())
          : { e: focus.e, n: focus.n, headingRad: focus.headingRad, radiusM };
        const next: Shown = {
          look,
          whole,
          mark: focus,
          revision: ctx.map.revision(),
          dark: ctx.map.dark,
        };
        if (!needsDraw(shown, next, ROUND_SIZE_PX)) return false;
        if (!data || dataRevision !== next.revision) {
          data = prepare(ctx.map.shapes());
          dataRevision = next.revision;
        }
        const lens = lensFor(look, ROUND_SIZE_PX);
        // Walking, the mark is the middle and points up (the map turns under it); overhead it stands where you are.
        const at = whole ? project(lens, focus.e, focus.n) : [lens.cx, lens.cy];
        const limit = lens.rimPx - 6;
        const dx = at[0]! - lens.cx;
        const dy = at[1]! - lens.cy;
        const out = Math.hypot(dx, dy);
        const kept = out > limit ? limit / out : 1;
        drawRound(
          g,
          data,
          lens,
          ctx.map.dark ? DARK : LIGHT,
          { x: lens.cx + dx * kept, y: lens.cy + dy * kept, headingRad: whole ? focus.headingRad : 0 },
          whole,
        );
        shown = next;
        return false;
      },
      exit() {
        g?.clearRect(0, 0, ROUND_SIZE_PX, ROUND_SIZE_PX);
        g = null;
        shown = null;
      },
    };
  },
});
