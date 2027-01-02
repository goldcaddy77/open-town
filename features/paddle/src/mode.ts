// What the mode switcher shows for paddling a canoe, in a file of its own so the switcher never loads the mode's code.
export default {
  id: "paddle",
  name: "Canoe",
  // A low open hull with one paddle. One mode: a tap swaps canoe and kayak on the water.
  icon: ["M2 14q10 6 20 0z", "M6 14l-2-3", "M18 14l2-3", "M15 3l-4 12", "M13.5 15.5l3 2"],
  usable: (here: { startPoint: unknown }) => here.startPoint !== null,
};
