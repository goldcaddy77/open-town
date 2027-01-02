// An invented way of getting around for the browser test of the mode switcher: usable only within reach of a start point the town lists.
import { defineMode } from "@opentown/engine";

export default defineMode({
  id: "pier",
  name: "Pier",
  icon: ["M4 12h16", "M12 4v16"],
  usable: (here) => here.startPoint !== null,
});
