// Car mode: pick the car at a start point and drive through town. Gas, brake and the wheel are pads under the
// thumbs on a phone and W, S, A and D (or the arrow keys) on a computer. The driving itself is Open Cambridge's
// (`viewer/take-wheel.mjs`, credited in NOTICE.md), run on the town's own data: the ground under it, the solids it
// cannot pass, the streets it grips. Its races, courses and rail contact are given nothing. The car is one plain
// shape made in `body.ts`, and the view is their following camera. Where you can start is the town's data (setting
// `car.start_points`, see the engine's start-points); the code loads only when someone taps the button there.
import { defineFeature } from "@opentown/engine";
import { streetMissing } from "./ahead";
import { BODY, type CarBody, makeBody } from "./body";
import { chase, rideHeading } from "./chase";
import { type Car, type Controls, type Pose, startCar, stepCar, theirWorld } from "./drive";

export const PADS = [
  { id: "left", label: "Left", keys: ["a", "arrowleft"] },
  { id: "right", label: "Right", keys: ["d", "arrowright"] },
  { id: "gas", label: "Gas", keys: ["w", "arrowup"] },
  { id: "brake", label: "Brake", keys: ["s", "arrowdown"] },
];

/** The car is taken to be stopped below this, metres a second. */
export const STOPPED_MPS = 1;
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
  setup(ctx) {
    const cam = ctx.camera;
    // A house, a wall the town draws as solid, or the edge of the published area.
    const solid = (e: number, n: number) => ctx.query.inside(e, n) || !ctx.query.inArea(e, n);
    // Also a deep retaining wall between the car's middle (where it was last frame) and the point: the walker is stopped
    // by those too, and `move` is the walker's own way of telling.
    const blocked = (e: number, n: number) => {
      if (solid(e, n)) return true;
      const [x, y] = ctx.query.move(pose.e, pose.n, e - pose.e, n - pose.n);
      return Math.hypot(x - e, y - n) > 1e-3;
    };
    let car: Car = startCar(0, 0, 0);
    let body: CarBody | null = null;
    let pose: Pose = { e: 0, n: 0, u: 0, yaw: 0, speedMps: 0 };
    let view = 0;
    let hinting = false;
    let escapeWas = false;
    let waitingWas = false;
    // Their street model is made again only when the town's outlines change (a square came in).
    let built = -1;
    let their = theirWorld({ blocked, groundHeight: ctx.query.groundHeight, roads: [] });
    const refreshWorld = () => {
      const revision = ctx.map.revision();
      if (revision === built) return;
      built = revision;
      their = theirWorld({
        blocked,
        groundHeight: ctx.query.groundHeight,
        roads: ctx.map.shapes().roads,
      });
    };
    const hint = (text: string | null) => {
      hinting = text !== null;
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
    const leave = () => {
      if (Math.abs(pose.speedMps) > STOPPED_MPS) {
        hint("Stop the car to get out.");
        return;
      }
      const at = exitSpot(pose, solid);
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
        if (solid(e, n)) {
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
        ctx.ui.setAction({ label: "Get out", run: leave });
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
        // Until the street ahead is drawn with its walls, the car slows and stops short of it: it never meets a house without one.
        const waiting = streetMissing(pose, ctx.map.streetIn);
        if (waiting) hint("The street ahead is still being drawn.");
        else if (waitingWas && !pressing) hint(null);
        waitingWas = waiting;
        pose = stepCar(car, waiting ? { ...held, gas: false, brake: pose.speedMps > 0.5 } : held, dt, their);
        // The squares it can reach along the streets are drawn as full streets, with their walls, before it gets there.
        ctx.map.lookAhead({ e: pose.e, n: pose.n, headingRad: pose.yaw, speedMps: pose.speedMps });
        view = rideHeading(view, pose.yaw, dt);
        place();
        return pressing || Math.abs(pose.speedMps) > 0.01;
      },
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
      },
    };
  },
});
