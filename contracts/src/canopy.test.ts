import { expect, test } from "bun:test";
import { canopyFacade, canopyHabit, DEFAULT_FACADE, habitFor, TREE_HABITS } from "./index";

test("a canopy's facade gives back its habit and leaf, and a release that recorded none gives no habit", () => {
  for (const habit of TREE_HABITS) {
    const bare = canopyFacade(habit, false);
    expect(canopyHabit({ window_cols: bare.window_cols! })).toBe(habit);
    expect(bare.window_rows).toBe(1);
    expect(canopyFacade(habit, true).window_rows).toBe(0);
  }
  expect(canopyHabit(DEFAULT_FACADE)).toBeNull();
});

test("the habit a tree is given is the pack table's by species, else the claim, else the default", () => {
  expect(habitFor(undefined, "Spruce", { spruce: "conifer" })).toBe("conifer");
  expect(habitFor("weeping", "Spruce", { spruce: "conifer" })).toBe("weeping");
  expect(habitFor(undefined, "Mystery", {}, "oval")).toBe("oval");
});
