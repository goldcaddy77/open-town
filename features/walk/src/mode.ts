// What the mode switcher shows for walking, in a file of its own so the switcher never loads the mode's code.
import { defineMode } from "@opentown/engine";

export default defineMode({
  id: "walk",
  name: "Walk",
  // A person, the same outline the map switch uses for the way back to the street.
  icon: [
    "M11 21l2-6-3-3 1-5 4 2 3 1",
    "M10.5 8.5L8 12",
    "M13 15l3 6",
    "M15 4.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  ],
  usable: () => true,
});
