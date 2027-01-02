// Paddle mode: sit in a canoe or a kayak on a pond or lake and paddle it. Three pads under the thumbs on a phone
// (Left, Paddle, Right) and W, A, D or the arrow keys on a computer; S or the down arrow (or Left and Right together)
// backs water, Shift sprints. A tap on the picture, or B, swaps canoe and kayak where the boat lies.
// The movement is Open Cambridge's boat code (`river/sculling.mjs`, `viewer/rowing-stroke.mjs`, at their own paths),
// given each boat's own length, weight, drag, stroke and turn (`boats.ts`). The boat stays on the water: the town's
// drawn water (its islands are holes in it) is the only place it floats, asked with `query.waterHeightAt` alone.
// Where you can start is the town's own data (setting `paddle.start_points`, see the engine's start-points), and
// the code loads when someone picks paddling in the switcher; in a streamed town the pond's whole outline is read on
// that tap too (`water`). Leaving the boat puts you on the nearest shore. Uses only the feature context.
import { defineFeature } from "@opentown/engine";
import { z } from "zod";
import {
  BOAT_KINDS,
  BOATS,
  type BoatKind,
  eastM,
  hullOf,
  northM,
  otherKind,
  type Paddler,
  paddlerAt,
  speedMps,
  stepPaddler,
  yawOf,
} from "./boats";
import { type BoatLook, buildBoatLook } from "./look";
import { hullFloatsAt, launchSpot, shoreSpot } from "./shore";

const settings = z.object({
  /** How high the paddler's eyes are above the water, metres. */
  eye_height_m: z.number().positive().default(1),
  /** The boat you start in; a tap or B swaps it. */
  boat: z.enum(["canoe", "kayak"]).default("canoe"),
});

const PADS = [
  { id: "left", label: "Left", keys: ["a", "arrowleft"] },
  { id: "paddle", label: "Paddle", keys: ["w", "arrowup"] },
  { id: "right", label: "Right", keys: ["d", "arrowright"] },
];
const HEAD_LIMIT = 1.4;

export default defineFeature({
  id: "paddle",
  kind: "mode",
  title: "Paddle",
  settings,
  water: true,
  setup(ctx, s) {
    let kind: BoatKind = BOAT_KINDS.includes(s.boat) ? s.boat : "canoe";
    let boat: Paddler = paddlerAt(kind, 0, 0, 0);
    let look: BoatLook | null = null;
    let head = 0;
    let pitch = 0;
    let stuck = false;
    // The walker's own place before the boat, so a launch that fails puts them back exactly there.
    let prior: { position: { e: number; n: number; u: number }; yaw_deg: number } | null = null;
    // Whether a hint of ours is showing: it goes on the first stroke, never while the boat only glides.
    let hinting = false;
    let escapeWas = false;
    let swapWas = false;
    const hint = (text: string | null) => {
      hinting = text !== null;
      ctx.ui.setHint(text);
    };
    const cam = ctx.camera;
    const isWater = (e: number, n: number) => ctx.query.waterHeightAt(e, n) !== null;
    const floatsFor = (k: BoatKind) => (e: number, n: number, yaw: number) =>
      hullFloatsAt(isWater, e, n, yaw, hullOf(k));
    const level = () =>
      ctx.query.waterHeightAt(eastM(boat), northM(boat)) ?? ctx.query.groundHeight(eastM(boat), northM(boat));
    const place = () => {
      const e = eastM(boat);
      const n = northM(boat);
      const y = level();
      cam.position.set(e, y + s.eye_height_m, -n);
      cam.rotation.set(pitch, -(yawOf(boat) + head), 0);
      if (look) {
        look.group.position.set(e, y, -n);
        look.group.rotation.set(0, -yawOf(boat), 0);
        look.pose(boat.quad.phase, boat.quad.strokes);
      }
      ctx.invalidate();
    };
    const showLook = () => {
      if (look) {
        ctx.scene.remove(look.group);
        look.dispose();
      }
      look = buildBoatLook(kind);
      ctx.scene.add(look.group);
    };
    /** Swaps the boat where it lies, when the other one fits the water there. */
    const swap = () => {
      const to = otherKind(kind);
      const e = eastM(boat);
      const n = northM(boat);
      if (!floatsFor(to)(e, n, yawOf(boat))) {
        hint(`There is no room here for the ${BOATS[to].title.toLowerCase()}.`);
        return;
      }
      kind = to;
      boat = paddlerAt(kind, e, n, yawOf(boat));
      showLook();
      hint(`${BOATS[kind].title}. Tap or press B for the ${BOATS[otherKind(kind)].title.toLowerCase()}.`);
      place();
    };
    const leave = () => {
      const to = shoreSpot(
        [eastM(boat), northM(boat)],
        isWater,
        (e, n) => ctx.query.inside(e, n) || !ctx.query.inArea(e, n),
      );
      // With no shore in reach (the pond runs past the loaded area) the boat stays put and says so.
      if (!to) {
        hint("There is no shore close enough to land on.");
        return;
      }
      ctx.modes.leave({
        position: { e: to[0], n: to[1], u: 0 },
        yaw_deg: (Math.atan2(to[0] - eastM(boat), to[1] - northM(boat)) * 180) / Math.PI,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: cam.fov,
      });
    };
    return {
      enter(start) {
        prior = {
          position: { e: cam.position.x, n: -cam.position.z, u: 0 },
          yaw_deg: (-cam.rotation.y * 180) / Math.PI,
        };
        escapeWas = ctx.input.held("escape");
        swapWas = ctx.input.held("b");
        const yaw = (start.yaw_deg * Math.PI) / 180;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        const at = launchSpot([start.position.e, start.position.n], yaw, isWater, hullOf(kind));
        ctx.input.setPads(PADS);
        ctx.ui.setAction({ label: "Leave boat", run: leave });
        if (!at) {
          // The start point is not by water: say so and let the walker go back at once.
          stuck = true;
        } else {
          boat = paddlerAt(kind, at[0], at[1], yaw);
          showLook();
          hint(
            `${BOATS[kind].title}. Hold Paddle to go, Left and Right to turn. Tap for the ${BOATS[otherKind(kind)].title.toLowerCase()}.`,
          );
        }
        head = 0;
        pitch = (-4 * Math.PI) / 180;
        if (!stuck) place();
      },
      update(dt) {
        if (stuck && prior) {
          const back = prior;
          stuck = false;
          ctx.modes.leave({
            position: back.position,
            yaw_deg: back.yaw_deg,
            pitch_deg: 0,
            roll_deg: 0,
            vfov_deg: cam.fov,
          });
          // After the leave, so walk's own hint does not cover it.
          hint("There is no water here to paddle on.");
          return true;
        }
        // One press of Escape leaves once, however long it is held.
        const escapeDown = ctx.input.held("escape");
        const pressed = escapeDown && !escapeWas;
        escapeWas = escapeDown;
        if (pressed) {
          leave();
          return true;
        }
        // A tap on the picture, or one press of B, swaps the boat.
        const swapDown = ctx.input.held("b");
        const swapPressed = swapDown && !swapWas;
        swapWas = swapDown;
        if (ctx.input.taps().length > 0 || swapPressed) swap();
        const [lx, ly] = ctx.input.look();
        const left = ctx.input.held("left");
        const right = ctx.input.held("right");
        const keys = {
          paddle: ctx.input.held("paddle"),
          sprint: ctx.input.held("shift"),
          // Left and Right together steer nowhere, so they back water.
          back: ctx.input.held("s") || ctx.input.held("arrowdown") || (left && right),
          left,
          right,
        };
        const moving = keys.paddle || keys.back || left || right;
        const gliding = Math.abs(speedMps(boat)) > 0.01 || Math.abs(boat.quad.turn) > 0.001;
        const looked = lx !== 0 || ly !== 0;
        if (looked) {
          // A drag turns the paddler's head, as in walk, within a little under a quarter turn either side of the bow.
          head = Math.max(-HEAD_LIMIT, Math.min(HEAD_LIMIT, head - lx));
          pitch = Math.max(-0.7, Math.min(0.7, pitch + ly));
        }
        if (keys.paddle && hinting) hint(null);
        // The paddle keeps moving to the end of its stroke after the keys are up, so it is stepped while it is not at rest.
        if (moving || gliding || boat.quad.rate > 0) boat = stepPaddler(boat, keys, dt, floatsFor(kind));
        place();
        return looked || gliding || moving || boat.quad.rate > 0;
      },
      exit() {
        if (look) {
          ctx.scene.remove(look.group);
          look.dispose();
          look = null;
        }
        ctx.input.setPads(null);
        ctx.ui.setAction(null);
        ctx.ui.setHint(null);
      },
      // The switcher's person ends the paddle the way the boat's own button does: on the nearest shore.
      leave,
    };
  },
});
