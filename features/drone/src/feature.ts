// Drone mode: pick it where you stand and the drone takes off from there, flies over the roofs and lands you walking.
// The drone keeps a set height above roofs and a set distance from house walls (the town's settings `drone.roof_clearance_m`
// and `drone.wall_clearance_m`), except over the spot it took off from. The flight is Open Cambridge's own (`viewer/drone.mjs`,
// credited in NOTICE.md), carried as it is and reached only through `flight.ts`, which turns our metres into their units
// and gives it the town's ground, roofs, crowns and water. Drag to turn, the Forward and Back pads or the arrow keys to
// fly, the Up and Down pads or W and S to climb, A and D to turn, Land to set down. The edge of the town's area holds
// it; a crash or the water puts you back where you took off. Uses only the feature
// context, so it works in any town.
import { defineFeature } from "@opentown/engine";
import {
  type Clearance,
  type Craft,
  DEFAULT_CLEARANCE,
  homeOf,
  liftAgain,
  seatView,
  stepFlight,
  sticksFrom,
  type TownSurface,
  takeOff,
  toMetres,
  walkingSpot,
} from "./flight";

/** Eye height when the town sets none: walking uses the same setting, so the view does not shift between the two. */
const EYE_FALLBACK_M = 1.6;
/** How far the view tilts from level, radians of their elevation control. */
const ELEVATION_LIMIT = 1;
const NOTICE_S = 2.5;

/** The town's own number for a setting, or the default when it sets none (or a number that is no use). */
export function townNumber(settings: Record<string, unknown>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

/** The pads on screen and the keys that hold each; W and S are theirs for climbing, the arrows for flying. */
const PADS = [
  { id: "back", label: "Back", keys: ["arrowdown"] },
  { id: "forward", label: "Forward", keys: ["arrowup"] },
  { id: "down", label: "Down", keys: ["s"] },
  { id: "up", label: "Up", keys: ["w"] },
];
/** A key of theirs and the pad that holds it as well. */
const PAD_OF_KEY: Record<string, string> = { w: "up", s: "down", arrowup: "forward", arrowdown: "back" };

export default defineFeature({
  id: "drone",
  kind: "mode",
  title: "Drone",
  setup(ctx) {
    // How close to the houses it flies: the town's `drone.roof_clearance_m` and `drone.wall_clearance_m`, read as walking
    // reads its speeds, and the same for a link as for flying.
    const clear: Clearance = {
      roofM: townNumber(ctx.town.settings, "drone.roof_clearance_m", DEFAULT_CLEARANCE.roofM),
      wallM: townNumber(ctx.town.settings, "drone.wall_clearance_m", DEFAULT_CLEARANCE.wallM),
    };
    const cam = ctx.camera;
    const q = ctx.query;
    const town: TownSurface = {
      ground: (e, n) => q.groundHeight(e, n),
      solidTop: (e, n) => q.obstacleTop(e, n, 0),
      buildingTop: (e, n, radiusM) => q.obstacleTop(e, n, radiusM, "building"),
      known: (e, n) => q.obstaclesKnown(e, n),
      waterLevel: (e, n) => q.waterHeightAt(e, n),
      inside: (e, n) => q.inside(e, n),
      inArea: (e, n) => q.inArea(e, n),
    };
    let craft: Craft = takeOff(town, 0, 0, 0, clear);
    let elevation = 0;
    let landing = false;
    let noticeLeft = 0;

    const eyeM = () => {
      const v = ctx.town.settings["walk.eye_height_m"];
      return typeof v === "number" && v > 0 ? v : EYE_FALLBACK_M;
    };
    const place = () => {
      const view = seatView(craft, elevation);
      cam.position.set(view.e, view.up, -view.n);
      // Three.js yaw is counter-clockwise from -z (north); ours is clockwise from north.
      cam.rotation.set(view.pitch, -craft.yaw, 0);
      ctx.invalidate();
    };
    const notice = (text: string) => {
      ctx.ui.setHint(text);
      noticeLeft = NOTICE_S;
    };
    /** Back to walking at a spot, level, facing the way the drone faced. */
    const walkAt = (e: number, n: number, yaw: number) => {
      ctx.modes.leave({
        position: { e, n, u: q.groundHeight(e, n) + eyeM() },
        yaw_deg: ((((yaw * 180) / Math.PI) % 360) + 360) % 360,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: cam.fov,
      });
    };
    const held = (name: string) =>
      ctx.input.held(name) || (name in PAD_OF_KEY && ctx.input.held(PAD_OF_KEY[name]!));

    return {
      enter(start) {
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        let { e, n } = start.position;
        // Never take off from inside a house, under a crown, or from outside the area: the nearest street is where it waits.
        if (q.inside(e, n) || q.obstacleTop(e, n, 0) !== null || !q.inArea(e, n)) {
          const r = q.nearestRoadPoint(e, n);
          if (r) [e, n] = [r.e, r.n];
        }
        craft = takeOff(town, e, n, (start.yaw_deg * Math.PI) / 180, clear);
        elevation = 0;
        landing = false;
        ctx.input.setPads(PADS);
        ctx.ui.setAction({
          label: "Land",
          run() {
            landing = true;
            ctx.ui.setHint(null);
          },
        });
        notice("Drag to turn. Forward and Back fly, Up and Down climb. Tap Land to set down.");
        place();
      },
      update(dt) {
        const [lx, ly] = ctx.input.look();
        if (lx || ly) {
          // Drag grabs the view, as in street-level photo viewers: drag left to look right.
          craft = { ...craft, yaw: craft.yaw - lx };
          elevation = Math.max(-ELEVATION_LIMIT, Math.min(ELEVATION_LIMIT, elevation - ly));
        }
        ctx.input.taps();
        const asked = sticksFrom(held);
        // Climbing is a change of mind: it cancels a landing asked for.
        if (asked.climb > 0) landing = false;
        const stick = landing && asked.climb === 0 ? { ...asked, climb: -1 } : asked;
        const step = stepFlight(craft, stick, dt, town, clear);
        craft = step.craft;
        if (noticeLeft > 0) {
          noticeLeft -= dt;
          if (noticeLeft <= 0) ctx.ui.setHint(null);
        }
        if (step.loading && (asked.ahead !== 0 || asked.side !== 0) && noticeLeft <= 0)
          notice("Houses are still loading here. Climb, or wait.");
        if (step.covered && (asked.ahead !== 0 || asked.side !== 0) && noticeLeft <= 0)
          notice("Climb clear of the house or tree first.");
        if (step.keptOff && noticeLeft <= 0)
          notice(
            landing
              ? "Too close to a house to land here. Fly out over open ground to land."
              : "Keep your distance from the houses. Fly higher to go over.",
          );
        if (step.atEdge && noticeLeft <= 0) notice("This is the edge of the area. Turn back.");
        if (craft.crashed || craft.splash) {
          const home = homeOf(craft);
          walkAt(home.e, home.n, home.yaw);
          ctx.ui.setHint(
            craft.splash
              ? "The drone went into the water. You are back where you took off."
              : "You crashed. You are back where you took off.",
          );
          return true;
        }
        if (craft.landed) {
          const spot = walkingSpot(craft, town);
          if (spot) {
            walkAt(spot[0], spot[1], craft.yaw);
            return true;
          }
          // A roof, the water or a house: climb again and try somewhere else.
          landing = false;
          craft = liftAgain(craft);
          notice(
            town.known(toMetres(craft.x), toMetres(craft.y))
              ? "You cannot land here. Fly out over open ground to land."
              : "Houses are still loading here. Climb, or wait.",
          );
        }
        place();
        return true;
      },
      exit() {
        landing = false;
        noticeLeft = 0;
        ctx.input.setPads(null);
        ctx.ui.setAction(null);
        ctx.ui.setHint(null);
      },
    };
  },
});
