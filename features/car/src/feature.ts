// Car mode: pick the car at a start point and drive through town. Gas, brake and the wheel are pads under the
// thumbs on a phone and W, S, A and D (or the arrow keys) on a computer. The driving itself is Open Cambridge's
// (`viewer/take-wheel.mjs`, credited in NOTICE.md), run on the town's own data: the ground under it, the solids it
// cannot pass, the streets it grips. Its races, courses and rail contact are given nothing. The car is one plain
// shape made in `body.ts`, and the view is their following camera. Where you can start is the town's data (setting
// `car.start_points`, see the engine's start-points); the code loads only when the car is picked in the switcher.
import { defineFeature } from "@opentown/engine";
import { closedWays } from "./ahead";
import { BODY, type CarBody, makeBody } from "./body";
import { chase, rideHeading } from "./chase";
import { type Car, type Controls, type Pose, startCar, stepCar, theirWorld } from "./drive";
import { meetsWall } from "./walls";
import { onRoad } from "./water";

export const PADS = [
  { id: "left", label: "Left", keys: ["a", "arrowleft"] },
  { id: "right", label: "Right", keys: ["d", "arrowright"] },
  { id: "gas", label: "Gas", keys: ["w", "arrowup"] },
  { id: "brake", label: "Brake", keys: ["s", "arrowdown"] },
];

/** The car is taken to be stopped below this, metres a second. */
export const STOPPED_MPS = 1;
/** Said when a past year is opened while driving, as the engine says it when the car is picked in one. */
const PAST_HINT = "This is not available in a past year.";
/** How far from the car's middle a person stands after getting out, metres: beside it, clear of the body. */
const BESIDE_M = BODY.width / 2 + 1.2;
/** The places to try, as a turn from the car's nose (radians) and a distance from its middle (metres), best first. */
export const EXITS: [number, number][] = [
  [Math.PI / 2, BESIDE_M],
  [-Math.PI / 2, BESIDE_M],
  [Math.PI / 2, BESIDE_M + 1.5],
  [-Math.PI / 2, BESIDE_M + 1.5],
  [Math.PI, BODY.length / 2 + 1.5],
  [0, BODY.length / 2 + 1.5],
];

/** Where a person gets out: the first place beside the car that is free, or null when there is none. */
export function exitSpot(
  pose: Pick<Pose, "e" | "n" | "yaw">,
  blocked: (e: number, n: number) => boolean,
): [number, number] | null {
  for (const [turn, away] of EXITS) {
    const a = pose.yaw + turn;
    const at: [number, number] = [pose.e + Math.sin(a) * away, pose.n + Math.cos(a) * away];
    if (!blocked(at[0], at[1])) return at;
  }
  return null;
}

export default defineFeature({
  id: "car",
  kind: "mode",
  title: "Car",
  // The full streets, with their walls, are today's: in a past year they are hidden on purpose and nothing is on its way.
  todayOnly: true,
  setup(ctx) {
    const cam = ctx.camera;
    // The streets as the outlines give them, kept for the water test and their street model below.
    let streets = ctx.map.shapes().roads;
    // A house, a wall the town draws as solid, the edge of the published area, or water (a pond, a lake) that is not
    // under a road or a bridge over it. Getting out uses the same test, so a walker is never put on water.
    const blocked = (e: number, n: number) =>
      ctx.query.inside(e, n) ||
      !ctx.query.inArea(e, n) ||
      (ctx.query.waterHeightAt(e, n) !== null && !onRoad(e, n, streets));
    let car: Car = startCar(0, 0, 0);
    let body: CarBody | null = null;
    let pose: Pose = { e: 0, n: 0, u: 0, yaw: 0, speedMps: 0 };
    let view = 0;
    let hinting = false;
    let hintText: string | null = null;
    let escapeWas = false;
    let waitingWas = false;
    // Their street model is made again only when the town's outlines change (a square came in).
    let built = -1;
    let their = theirWorld({ blocked, groundHeight: ctx.query.groundHeight, roads: [] });
    const refreshWorld = () => {
      const revision = ctx.map.revision();
      if (revision === built) return;
      built = revision;
      streets = ctx.map.shapes().roads;
      their = theirWorld({ blocked, groundHeight: ctx.query.groundHeight, roads: streets });
    };
    const hint = (text: string | null) => {
      hinting = text !== null;
      // Said once: a hint held across frames is not set again each frame.
      if (text === hintText) return;
      hintText = text;
      ctx.ui.setHint(text);
    };
    const place = () => {
      if (body) {
        // The nose follows the slope under the car.
        const half = BODY.length / 2;
        const [sx, sy] = [Math.sin(pose.yaw) * half, Math.cos(pose.yaw) * half];
        const rise =
          ctx.query.groundHeight(pose.e + sx, pose.n + sy) - ctx.query.groundHeight(pose.e - sx, pose.n - sy);
        body.object.position.set(pose.e, pose.u, -pose.n);
        body.object.rotation.set(Math.atan2(rise, BODY.length), -pose.yaw, 0, "YXZ");
      }
      const view3 = chase(pose.e, pose.n, pose.u, view);
      cam.position.set(view3.position[0], view3.position[1], view3.position[2]);
      cam.lookAt(view3.target[0], view3.target[1], view3.target[2]);
      ctx.invalidate();
    };
    const leave = (force = false) => {
      if (!force && Math.abs(pose.speedMps) > STOPPED_MPS) {
        hint("Stop the car to get out.");
        return;
      }
      const at = exitSpot(pose, blocked);
      if (!at) {
        hint("There is no room to get out here.");
        return;
      }
      ctx.modes.leave({
        position: { e: at[0], n: at[1], u: 0 },
        yaw_deg: (pose.yaw * 180) / Math.PI,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: cam.fov,
      });
    };
    return {
      enter(start) {
        let [e, n] = [start.position.e, start.position.n];
        // Never start inside a building: the nearest street instead.
        if (blocked(e, n)) {
          const r = ctx.query.nearestRoadPoint(e, n);
          if (r) [e, n] = [r.e, r.n];
        }
        const yaw = (start.yaw_deg * Math.PI) / 180;
        car = startCar(e, n, yaw);
        built = -1;
        refreshWorld();
        pose = { e, n, u: ctx.query.groundHeight(e, n), yaw, speedMps: 0 };
        view = yaw;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        body = makeBody();
        ctx.scene.add(body.object);
        escapeWas = ctx.input.held("escape");
        ctx.input.setPads(PADS);
        ctx.ui.setAction({ label: "Get out", run: () => leave() });
        hintText = null;
        hint("Hold Gas to go and Brake to stop. Steer with Left and Right, or W, S, A and D.");
        ctx.map.lookAhead({ e, n, headingRad: yaw, speedMps: 0 });
        place();
      },
      update(dt) {
        const escapeDown = ctx.input.held("escape");
        const pressed = escapeDown && !escapeWas;
        escapeWas = escapeDown;
        if (pressed) {
          leave();
          return true;
        }
        // A tap or a drag on the picture means nothing here; left saved, it would act on the walker after leaving.
        ctx.input.taps();
        ctx.input.look();
        const held: Controls = {
          gas: ctx.input.held("gas"),
          brake: ctx.input.held("brake"),
          left: ctx.input.held("left"),
          right: ctx.input.held("right"),
        };
        const pressing = held.gas || held.brake || held.left || held.right;
        if (pressing && hinting) hint(null);
        refreshWorld();
        // The streets are today's: in a past year the drive ends where the car stands.
        if (ctx.map.past()) {
          leave(true);
          ctx.ui.setHint(PAST_HINT);
          return true;
        }
        // Until the street ahead is drawn with its walls, the car slows and stops short of it: it never meets a house
        // without one. Only the way into a missing square is closed: a car at a stand may drive away from one.
        const closed = closedWays(pose, ctx.map.streetIn);
        const waiting = closed.forward || closed.back;
        if (waiting) hint("The street ahead is still being drawn.");
        else if (waitingWas && !pressing) hint(null);
        waitingWas = waiting;
        const steered: Controls = { ...held };
        if (closed.forward) {
          steered.gas = false;
          if (pose.speedMps > 0.5) steered.brake = true;
        }
        // Brake at a stand is reverse.
        if (closed.back) steered.brake = steered.brake && pose.speedMps > 0.5;
        const before = { ...pose };
        const snapshot = { ...car };
        pose = stepCar(car, steered, dt, their);
        // A deep retaining wall stops the car where it is, the walls of a sunken drive as the walker's are.
        if (meetsWall(before, pose, ctx.query.blocks)) {
          Object.assign(car, snapshot, { vx: 0, vy: 0, speed: 0, spin: 0 });
          car.race.player.speed = 0;
          pose = { ...before, speedMps: 0 };
        }
        // The squares it can reach along the streets are drawn as full streets, with their walls, before it gets there.
        ctx.map.lookAhead({ e: pose.e, n: pose.n, headingRad: pose.yaw, speedMps: pose.speedMps });
        view = rideHeading(view, pose.yaw, dt);
        place();
        return pressing || Math.abs(pose.speedMps) > 0.01;
      },
      // The switcher's person ends the drive the way Get out does: beside the car, only when it is stopped.
      leave: () => leave(),
      exit() {
        ctx.map.lookAhead(null);
        if (body) {
          ctx.scene.remove(body.object);
          body.dispose();
          body = null;
        }
        ctx.input.setPads(null);
        ctx.ui.setAction(null);
        ctx.ui.setHint(null);
        hintText = null;
      },
    };
  },
});
