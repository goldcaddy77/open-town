// Bike mode: ride through the town on Open Cambridge's bike (viewer/bike.mjs, imported from its own path).
// The thumb stick or W, A, S, D and the arrows steer and pedal (pull back to brake), Shift sprints, Space or
// the Brake button brakes, B or a tap on the bell rings it, Escape or the button gets off. The bike stays on the
// ground and stops at the walls the walker stops at (trees are CAD-3810, for every way of getting around). Where you can start is the town's own data
// (setting `bike.start_points`, see the engine's start-points), and the code loads only when someone picks it in the
// mode switcher. Uses only the feature context, so it works in any town.
import { defineFeature } from "@opentown/engine";
import { z } from "zod";
import { cameraRoll } from "../../../viewer/bike.mjs";
import { Held, turnFrom } from "../../../viewer/ride-controls.js";
import { createBikeState, type Ride, rideStep } from "./ride";
import { mountRig, type Rig } from "./rig";

/** The stick's push, from 0 to 1, that counts as pedalling or braking: a graze is neither. */
const STICK_DEAD = 0.2;
const HEAD_LIMIT = 1.4;
/** Their walk.js lowers the view by this much (radians) while the fork dips under braking. */
const DIP_TILT = 0.012;

export default defineFeature({
  id: "bike",
  kind: "mode",
  title: "Bike",
  settings: z.object({}),
  setup(ctx) {
    let bike = createBikeState();
    let e = 0;
    let n = 0;
    let yaw = 0;
    let head = 0;
    let pitch = 0;
    let eyeM = 1.5;
    let brakeButton = false;
    let bellDown = false;
    let escapeWas = false;
    let hinting = false;
    let rig: Rig | null = null;
    const held = new Held();
    const cam = ctx.camera;
    const hint = (text: string | null) => {
      hinting = text !== null;
      ctx.ui.setHint(text);
    };
    const place = () => {
      cam.position.set(e, ctx.query.groundHeight(e, n) + eyeM, -n);
      cam.rotation.set(pitch - bike.brakeDip * DIP_TILT, -(yaw + head), cameraRoll(bike.lean, false));
      rig?.pose(bike);
      ctx.invalidate();
    };
    const ground = {
      move: (fe: number, fn: number, de: number, dn: number) => ctx.query.move(fe, fn, de, dn),
      height: (fe: number, fn: number) => ctx.query.groundHeight(fe, fn),
    };
    const getOff = () => {
      ctx.modes.leave({
        position: { e, n, u: 0 },
        yaw_deg: (yaw * 180) / Math.PI,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: cam.fov,
      });
    };
    /** Fills their `held` set from the stick, the keys and the Brake button. */
    const read = () => {
      held.clear();
      const [f, r] = ctx.input.axes();
      if (f > STICK_DEAD) held.add("pedal");
      if (f < -STICK_DEAD || brakeButton || ctx.input.held(" ")) held.add("brake");
      if (ctx.input.held("shift")) held.add("Shift");
      // Keys turn all the way, as in their file; the stick turns by degrees (their `turnFrom`).
      if (ctx.input.held("a") || ctx.input.held("arrowleft")) held.add("a");
      if (ctx.input.held("d") || ctx.input.held("arrowright")) held.add("d");
      held.turn = turnFrom(r);
    };
    return {
      enter(start) {
        e = start.position.e;
        n = start.position.n;
        yaw = (start.yaw_deg * Math.PI) / 180;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        // Never start inside a building.
        if (ctx.query.inside(e, n)) {
          const r = ctx.query.nearestRoadPoint(e, n);
          if (r) [e, n] = [r.e, r.n];
        }
        bike = createBikeState();
        head = 0;
        pitch = 0;
        brakeButton = false;
        bellDown = ctx.input.held("b");
        escapeWas = ctx.input.held("escape");
        if (typeof document !== "undefined")
          rig = mountRig(document, {
            bell: () => rig?.ring(),
            brake: (down) => {
              brakeButton = down;
              ctx.invalidate();
            },
          });
        ctx.ui.setAction({ label: "Get off", run: getOff });
        hint(
          "Push the stick up to pedal and pull back to brake, or use W, S, A and D. Shift sprints, B rings the bell.",
        );
        place();
      },
      update(dt) {
        const escapeDown = ctx.input.held("escape");
        const pressed = escapeDown && !escapeWas;
        escapeWas = escapeDown;
        if (pressed) {
          getOff();
          return true;
        }
        // A tap on the picture means nothing here; left saved, it would act on the walker after getting off.
        ctx.input.taps();
        const [lx, ly] = ctx.input.look();
        const looked = lx !== 0 || ly !== 0;
        if (looked) {
          head = Math.max(-HEAD_LIMIT, Math.min(HEAD_LIMIT, head - lx));
          pitch = Math.max(-0.7, Math.min(0.7, pitch + ly));
        }
        const bell = ctx.input.held("b");
        if (bell && !bellDown) rig?.ring();
        bellDown = bell;
        read();
        const step: Ride = rideStep(bike, { e, n, yaw }, held, dt, ground);
        bike = step.state;
        [e, n, yaw, eyeM] = [step.e, step.n, step.yaw, step.eyeHeightM];
        if (hinting && step.mph > 0) hint(null);
        place();
        return looked || step.active || held.size > 0;
      },
      exit() {
        rig?.remove();
        rig = null;
        held.clear();
        ctx.ui.setAction(null);
        ctx.ui.setHint(null);
      },
    };
  },
});
