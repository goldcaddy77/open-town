// Row mode: sit in a boat on a pond or lake and row it with two oars. Left and right pads under the
// thumbs on a phone, A and D (or the arrow keys) on a computer; hold both to go straight, one to turn.
// The boat stays on the water: the town's drawn water (its islands are holes in it) is the only place it
// floats. Where you can start is the town's own data (setting `row.start_points`, see the engine's
// start-points), and the code loads only when someone picks it in the mode switcher; in a streamed town the pond's whole
// outline is read on that tap too (`water`), and the boat floats only on water that is known. Leaving the boat puts you on
// the nearest shore. Uses only the feature context, so it works in any town.
// The boat's movement is Open Cambridge's own sculling and stroke code (MIT, credited in NOTICE.md), through ./boat.
import { defineFeature } from "@opentown/engine";
import { z } from "zod";
import { type BoatState, boatAt, stepBoat, stepOnWater } from "./boat";
import { floatsAt, launchSpot, shoreSpot } from "./shore";

const settings = z.object({
  /** How high the rower's eyes are above the water, metres. */
  eye_height_m: z.number().positive().default(0.9),
});

const PADS = [
  { id: "left", label: "Left oar", keys: ["a", "arrowleft"] },
  { id: "right", label: "Right oar", keys: ["d", "arrowright"] },
];
const HEAD_LIMIT = 1.4;

export default defineFeature({
  id: "row",
  kind: "mode",
  title: "Row",
  settings,
  water: true,
  setup(ctx, s) {
    let boat: BoatState = boatAt(0, 0, 0);
    let head = 0;
    let pitch = 0;
    let stuck = false;
    // The walker's own place before the boat, so a launch that fails puts them back exactly there.
    let prior: { position: { e: number; n: number; u: number }; yaw_deg: number } | null = null;
    // Whether a hint of ours is showing: it goes on the first stroke, never while the boat only glides.
    let hinting = false;
    let escapeWas = false;
    const hint = (text: string | null) => {
      hinting = text !== null;
      ctx.ui.setHint(text);
    };
    const cam = ctx.camera;
    const isWater = (e: number, n: number) => ctx.query.waterHeightAt(e, n) !== null;
    const floats = (e: number, n: number) => floatsAt(isWater, e, n);
    const place = () => {
      const level = ctx.query.waterHeightAt(boat.e, boat.n) ?? ctx.query.groundHeight(boat.e, boat.n);
      cam.position.set(boat.e, level + s.eye_height_m, -boat.n);
      cam.rotation.set(pitch, -(boat.yaw + head), 0);
      ctx.invalidate();
    };
    const leave = () => {
      const to = shoreSpot(
        [boat.e, boat.n],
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
        yaw_deg: (Math.atan2(to[0] - boat.e, to[1] - boat.n) * 180) / Math.PI,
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
        const yaw = (start.yaw_deg * Math.PI) / 180;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        const at = launchSpot([start.position.e, start.position.n], yaw, isWater);
        ctx.input.setPads(PADS);
        ctx.ui.setAction({ label: "Leave boat", run: leave });
        if (!at) {
          // The start point is not by water: say so and let the walker go back at once.
          stuck = true;
        } else {
          boat = boatAt(at[0], at[1], yaw);
          hint("Hold the left and right pads to row, or A and D. Both together go straight.");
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
          hint("There is no water here to row on.");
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
        // A tap on the picture means nothing here; left saved, it would act on the walker after leaving.
        ctx.input.taps();
        const [lx, ly] = ctx.input.look();
        const oars = { left: ctx.input.held("left"), right: ctx.input.held("right") };
        const gliding = boat.speed > 0.01 || Math.abs(boat.turn) > 0.01;
        const looked = lx !== 0 || ly !== 0;
        if (looked) {
          // A drag turns the rower's head, as in walk, within a little under a quarter turn either side of the bow.
          head = Math.max(-HEAD_LIMIT, Math.min(HEAD_LIMIT, head - lx));
          pitch = Math.max(-0.7, Math.min(0.7, pitch + ly));
        }
        if ((oars.left || oars.right) && hinting) hint(null);
        if (oars.left || oars.right || gliding) {
          boat = stepOnWater(boat, stepBoat(boat, oars, dt), floats, dt);
        }
        place();
        return looked || gliding || oars.left || oars.right;
      },
      exit() {
        ctx.input.setPads(null);
        ctx.ui.setAction(null);
        ctx.ui.setHint(null);
      },
      // The switcher's person ends the row the way the boat's own button does: on the nearest shore.
      leave,
    };
  },
});
