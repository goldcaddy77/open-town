// Walk mode: first person at eye height. Drag to look, the thumb stick or keys to walk, tap a house
// to see what is known about it, tap the street to walk there. Collides with every solid the
// town's layers declare. Uses only the feature context, so it works in any town.
import { defineFeature } from "@opentown/engine";
import { z } from "zod";

const settings = z.object({
  speed_mps: z.number().positive().default(1.6),
  run_mps: z.number().positive().default(4),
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
    const speed = () => (ctx.town.settings["walk.speed_mps"] as number | undefined) ?? s.speed_mps;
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
            const info = ctx.query.inspect(hit.entityId);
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
          // Tap the ground or the street to walk there, up to 60 m away.
          if (hit && Math.hypot(hit.point[0] - e, hit.point[1] - n) < 60)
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
            const step = Math.min(d, speed() * 1.4 * dt);
            const [ne, nn] = ctx.query.move(e, n, (dx / d) * step, (dy / d) * step);
            if (Math.hypot(ne - e, nn - n) < step * 0.2) target = null;
            [e, n] = [ne, nn];
            moved = true;
          }
        }
        if (f || r) {
          const len = Math.hypot(f, r);
          const v = (len > 0.85 ? s.run_mps : speed()) * Math.min(1, len) * dt;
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
        ctx.ui.setHint(null);
      },
    };
  },
});
