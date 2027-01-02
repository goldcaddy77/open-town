// What the mode switcher shows for riding a bike, in a file of its own so the switcher never loads the mode's code.
export default {
  id: "bike",
  name: "Bike",
  // Two wheels, a frame and handlebars.
  icon: [
    "M5 19a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
    "M19 19a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
    "M5 15.5l4-7h6l4 7",
    "M9 8.5L8 6h-2",
    "M15 8.5l-1-3h3",
  ],
  usable: () => true,
};
