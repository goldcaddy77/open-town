// What the mode switcher shows for rowing, in a file of its own so the switcher never loads the mode's code.
// The boat is listed only within reach of a start point the town's data gives (a dock on water it can get into).
import { defineMode } from "@opentown/engine";

export default defineMode({
  id: "row",
  name: "Row",
  // A boat on the water.
  icon: ["M3 14h18l-2.5 5h-13z", "M12 14V4l5 8", "M3 22c3-1.5 6 1.5 9 0s6 1.5 9 0"],
  usable: (here) => here.startPoint !== null,
});
