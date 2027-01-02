// What the mode switcher shows for flying a drone, in a file of its own so the switcher never loads the mode's code.
export default {
  id: "drone",
  name: "Drone",
  // A body with four arms, each carrying a rotor.
  icon: [
    "M9 9h6v6H9z",
    "M9 9L4 4",
    "M15 9l5-5",
    "M9 15l-5 5",
    "M15 15l5 5",
    "M2 4h4",
    "M18 4h4",
    "M2 20h4",
    "M18 20h4",
  ],
  usable: () => true,
};
