// The code of the invented `pier` mode: it only says where it began, in the walk hint, so a test can see it run.
// It has no `leave`, so leaving it puts the walker down where the camera is.
import { defineFeature } from "@opentown/engine";

export default defineFeature({
  id: "pier",
  kind: "mode",
  title: "Pier",
  setup(ctx) {
    return {
      enter(start) {
        ctx.ui.setHint(`Pier at ${Math.round(start.position.e)},${Math.round(start.position.n)}`);
      },
      update: () => false,
      exit() {
        ctx.ui.setHint(null);
      },
    };
  },
});
