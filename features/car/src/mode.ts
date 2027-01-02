// What the mode switcher shows for driving a car, in a file of its own so the switcher never loads the mode's code.
export default {
  id: "car",
  name: "Car",
  // A car seen from the side.
  icon: ["M3 16v-4l2-5h14l2 5v4z", "M3 12h18", "M6 16v2", "M18 16v2", "M7 15h2", "M15 15h2"],
  usable: () => true,
};
