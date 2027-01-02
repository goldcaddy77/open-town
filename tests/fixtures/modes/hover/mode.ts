// An invented way of getting around for the browser test of the mode switcher: usable anywhere.
import { defineMode } from "@opentown/engine";

export default defineMode({
  id: "hover",
  name: "Hover",
  icon: ["M4 12h16", "M12 4v16"],
  usable: () => true,
});
