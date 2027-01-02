// The code of the invented `hover` mode. It says where it began in the walk hint, so a test can see it run, and it
// leaves on Escape as the boat does, so a test can see that a key meant for the switcher never reaches it. It has no
// `leave`, so picking another mode puts the walker down where the camera is.
import { defineFeature } from "@opentown/engine";

export default defineFeature({
  id: "hover",
  kind: "mode",
  title: "Hover",
  setup(ctx) {
    let escapeWas = false;
    return {
      enter(start) {
        escapeWas = ctx.input.held("escape");
        ctx.ui.setHint(`Hover at ${Math.round(start.position.e)},${Math.round(start.position.n)}`);
      },
      update() {
        const down = ctx.input.held("escape");
        const pressed = down && !escapeWas;
        escapeWas = down;
        if (pressed)
          ctx.modes.leave({
            position: { e: ctx.camera.position.x, n: -ctx.camera.position.z, u: 0 },
            yaw_deg: 0,
            pitch_deg: 0,
            roll_deg: 0,
            vfov_deg: ctx.camera.fov,
          });
        return false;
      },
      exit() {
        ctx.ui.setHint(null);
      },
    };
  },
});
