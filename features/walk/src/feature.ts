// Walk mode: first person at eye height. Drag to look, the thumb stick or keys to walk (push the
// stick to its rim, or hold Shift, to run), tap a house to see what is known about it, tap the
// street to walk there. Collides with every solid the town's layers declare. Uses only the feature
// context, so it works in any town.
import { defineFeature } from "@opentown/engine";
import { z } from "zod";
import { speedFor, tapSpeed } from "./speed";

const settings = z.object({
  speed_mps: z.number().positive().default(2.2),
  run_mps: z.number().positive().default(10),
  /** How far away a tap on the ground may send the walker. */
  tap_range_m: z.number().positive().default(150),
  eye_height_m: z.number().positive().default(1.6),
});

export default defineFeature({
  id: "walk",
  kind: "mode",
  title: "Walk",
  settings,
  setup(ctx, s) {
    let e = 0;
    let n = 0;
    let yaw = 0;
    let pitch = 0;
    let target: [number, number] | null = null;
    const cam = ctx.camera;
    const place = () => {
      cam.position.set(e, ctx.query.groundHeight(e, n) + s.eye_height_m, -n);
      // Three.js yaw is counter-clockwise from -z (north); ours is clockwise from north.
      cam.rotation.set(pitch, -yaw, 0);
      ctx.invalidate();
    };
    // A town may tune the speeds in its settings; the feature's own defaults apply otherwise.
    const setting = (key: string, fallback: number) => {
      const v = ctx.town.settings[key];
      return typeof v === "number" && v > 0 ? v : fallback;
    };
    const speeds = () => ({
      walk_mps: setting("walk.speed_mps", s.speed_mps),
      run_mps: setting("walk.run_mps", s.run_mps),
    });
    return {
      enter(start) {
        e = start.position.e;
        n = start.position.n;
        yaw = (start.yaw_deg * Math.PI) / 180;
        pitch = (start.pitch_deg * Math.PI) / 180;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        // Never start inside a building.
        if (ctx.query.inside(e, n)) {
          const r = ctx.query.nearestRoadPoint(e, n);
          if (r) [e, n] = [r.e, r.n];
        }
        place();
        ctx.ui.setHint("Drag to look around. Use the stick to walk. Tap a house to see what we know.");
      },
      update(dt) {
        const [lx, ly] = ctx.input.look();
        let moved = false;
        if (lx || ly) ctx.ui.setHint(null);
        if (lx || ly) {
          // Drag grabs the view, as in street-level photo viewers: drag left to look right.
          yaw -= lx;
          pitch = Math.max(-1.2, Math.min(1.2, pitch + ly));
          moved = true;
        }
        for (const tap of ctx.input.taps()) {
          const hit = ctx.query.pick(tap.x, tap.y);
          if (hit?.entityId) {
            // The tapped point picks which home of a shared house is shown first.
            const info = ctx.query.inspect(hit.entityId, hit.point, hit.part);
            if (
              info &&
              info.layer &&
              ctx.town.manifest.layers.find((l) => l.key === info.layer)?.render?.recipe === "building"
            ) {
              ctx.ui.showInspection(info);
              target = null;
              continue;
            }
          }
          ctx.ui.showInspection(null);
          // Tap the ground or the street to walk there.
          if (
            hit &&
            Math.hypot(hit.point[0] - e, hit.point[1] - n) < setting("walk.tap_range_m", s.tap_range_m)
          )
            target = [hit.point[0], hit.point[1]];
        }
        let [f, r] = ctx.input.axes();
        if (f || r) target = null;
        if (target) {
          const dx = target[0] - e;
          const dy = target[1] - n;
          const d = Math.hypot(dx, dy);
          if (d < 0.3) target = null;
          else {
            const step = Math.min(d, tapSpeed(d, speeds()) * dt);
            const [ne, nn] = ctx.query.move(e, n, (dx / d) * step, (dy / d) * step);
            if (Math.hypot(ne - e, nn - n) < step * 0.2) target = null;
            [e, n] = [ne, nn];
            moved = true;
          }
        }
        if (f || r) {
          const len = Math.hypot(f, r);
          const v = speedFor(len, speeds()) * dt;
          f /= len;
          r /= len;
          const de = (f * Math.sin(yaw) + r * Math.cos(yaw)) * v;
          const dn = (f * Math.cos(yaw) - r * Math.sin(yaw)) * v;
          [e, n] = ctx.query.move(e, n, de, dn);
          moved = true;
          ctx.ui.setHint(null);
        }
        if (moved) place();
        return moved || target !== null;
      },
      exit() {
        target = null;
        ctx.ui.setHint(null);
      },
    };
  },
});
