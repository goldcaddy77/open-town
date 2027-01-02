// The round map: a small disc in the bottom right corner that shows, normally, the 200 m round you and turns as you turn,
// with north marked. Tap it and the town is seen from above where you stand; overhead it shows the whole town,
// north up, with a mark at the middle of the screen. It draws with the 2D surface the page gives it, from the
// outlines the viewer already holds, so it adds no 3D pass, and only when you moved or turned enough to see it.
// A drag that starts on it turns the view like anywhere else: the input layer tells a drag from a tap.
// Nothing in it names a place: the outlines come from the town's own layers.
// Colours: the disc's ground, streets, buildings and water follow how the scene is lit (`ctx.map.dark`), so the disc
// and the scene read as one picture; the ring round it follows the page's light or dark scheme through the stylesheet.
import { defineFeature } from "@opentown/engine";
import { ROUND_REDRAW_MIN_SEC } from "./config";
import { DARK, drawRound, LIGHT, type Prepared, prepare, type Surface } from "./draw";
import { lensFor, needsDraw, project, type Shown, wholeTown } from "./view";

export default defineFeature({
  id: "minimap",
  kind: "panel",
  title: "Round map",
  setup(ctx) {
    const surface = ctx.map.surface;
    let g: Surface | null = null;
    let shown: Shown | null = null;
    let data: Prepared | null = null;
    let dataRevision = -1;
    let dataWhole: boolean | null = null;
    let labelledWhole: boolean | null = null;
    let labelledRadiusM = 0;
    // The size, radius and turning the last drawing used: a change in any is drawn at once, past the redraw gap.
    let sizePx = 0;
    let appliedRadiusM = 0;
    let appliedTurns = true;
    let appliedShown = true;
    let sinceDrawSec = 0;
    // The picture is drawn at the screen's own sharpness, in CSS pixels; a new width makes a new picture.
    const fit = (px: number) => {
      if (!surface || px === sizePx) return;
      const ratio = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
      surface.width = Math.round(px * ratio);
      surface.height = Math.round(px * ratio);
      g?.setTransform(ratio, 0, 0, ratio, 0, 0);
      sizePx = px;
      shown = null;
    };
    return {
      enter() {
        if (!surface) return;
        g = surface.getContext("2d");
        sizePx = 0;
        fit(ctx.map.settings().sizePx);
      },
      update(dt: number) {
        if (!g) return false;
        sinceDrawSec += dt;
        const asked = ctx.map.settings();
        const { radiusM } = asked;
        // Hidden, it draws and reads nothing; shown again, it draws at once.
        if (!asked.shown) {
          appliedShown = false;
          return false;
        }
        fit(asked.sizePx);
        if (!appliedShown || radiusM !== appliedRadiusM || asked.turns !== appliedTurns) {
          shown = null;
          appliedShown = true;
          appliedRadiusM = radiusM;
          appliedTurns = asked.turns;
        }
        // A tap while walking opens the overhead view above where the walker stands; overhead it does nothing.
        const taps = ctx.map.tapped();
        if (taps > 0 && ctx.map.view() === "street") ctx.map.openOverhead();
        const whole = ctx.map.view() === "map";
        // What a screen reader hears says what a tap does now: walking it opens the overhead view; overhead it does nothing.
        if (labelledWhole !== whole || labelledRadiusM !== radiusM) {
          surface?.setAttribute(
            "aria-label",
            whole
              ? "Map of the whole town, north up. Your place is marked."
              : `Map of the ${radiusM} metres around you. Tap to see the town from above.`,
          );
          surface?.setAttribute("role", whole ? "img" : "button");
          surface?.setAttribute("tabindex", whole ? "-1" : "0");
          labelledWhole = whole;
          labelledRadiusM = radiusM;
        }
        const focus = ctx.map.focus();
        // Walking with the map kept north up: the disc stays still and the mark turns.
        const fixedNorth = !whole && !asked.turns;
        const look = whole
          ? wholeTown(ctx.map.extent())
          : { e: focus.e, n: focus.n, headingRad: fixedNorth ? 0 : focus.headingRad, radiusM };
        // A streamed town reads the outlines of what the disc shows, nearest first, and the disc fills in as they come.
        // Overhead it reads the town's rough files and nothing nearer, so the picture is the same before and after near
        // squares arrive; its revision is the rough files', not the near squares'.
        ctx.map.need(whole ? "whole" : { e: look.e, n: look.n, radiusM });
        const overview = whole ? ctx.map.overview() : null;
        const next: Shown = {
          look,
          whole,
          mark: focus,
          revision: overview ? overview.revision : ctx.map.revision(),
          dark: ctx.map.dark,
          fixedNorth,
        };
        if (!needsDraw(shown, next, sizePx)) return false;
        // Walking redraws at most ROUND_REDRAW_MIN_SEC apart, so a fast walk costs a fraction of a frame on average;
        // switching between the disc and the whole town, or light and dark, is drawn at once.
        if (
          shown &&
          shown.whole === next.whole &&
          shown.dark === next.dark &&
          sinceDrawSec < ROUND_REDRAW_MIN_SEC
        )
          return false;
        sinceDrawSec = 0;
        if (!data || dataRevision !== next.revision || dataWhole !== whole) {
          data = overview ? prepare(overview.shapes, ctx.map.outline()) : prepare(ctx.map.shapes());
          dataRevision = next.revision;
          dataWhole = whole;
        }
        const lens = lensFor(look, sizePx);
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
          {
            x: lens.cx + dx * kept,
            y: lens.cy + dy * kept,
            headingRad: whole || fixedNorth ? focus.headingRad : 0,
          },
          whole,
        );
        shown = next;
        return false;
      },
      exit() {
        g?.clearRect(0, 0, sizePx, sizePx);
        g = null;
        shown = null;
      },
    };
  },
});
