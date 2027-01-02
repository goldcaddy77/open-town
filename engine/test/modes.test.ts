// The list the mode switcher shows, with two invented modes: the one that can be used anywhere and the one that
// needs a start point (a dock) within reach.
import { expect, test } from "bun:test";
import { defineMode } from "../src/feature";
import { listModes } from "../src/modes";
import type { StartPoint } from "../src/start-points";

const ground = defineMode({ id: "ground", name: "Ground", icon: ["M0 0"], usable: () => true });
const raft = defineMode({ id: "raft", name: "Raft", icon: ["M1 1"], usable: (h) => h.startPoint !== null });
const infos = { ground, raft };
const dock: StartPoint = { featureId: "raft", e: 100, n: 0, yaw_deg: 0, radius_m: 12 };

test("both modes are listed at the dock, the one for a dock is not listed away from it", () => {
  const at = (e: number) => listModes(["ground", "raft"], infos, "ground", { e, n: 0 }, [dock]);
  expect(at(95).map((m) => m.id)).toEqual(["ground", "raft"]);
  expect(at(95).map((m) => m.current)).toEqual([true, false]);
  expect(at(112).map((m) => m.id)).toEqual(["ground", "raft"]); // the exact limit
  expect(at(113).map((m) => m.id)).toEqual(["ground"]); // one past it
});

test("a mode the town lists and the build lacks is left out and breaks nothing", () => {
  const list = listModes(["ground", "drone", "raft", "bike"], infos, "ground", { e: 100, n: 0 }, [dock]);
  expect(list.map((m) => m.id)).toEqual(["ground", "raft"]);
  expect(listModes(["drone"], infos, "drone", { e: 0, n: 0 }, [])).toEqual([]);
});

test("the running mode stays listed even where it could not be started", () => {
  const list = listModes(["ground", "raft"], infos, "raft", { e: 900, n: 0 }, [dock]);
  expect(list).toEqual([
    { id: "ground", name: "Ground", icon: ["M0 0"], current: false },
    { id: "raft", name: "Raft", icon: ["M1 1"], current: true },
  ]);
});

test("a panel feature is never a mode", () => {
  const map = defineMode({ id: "minimap", name: "Map", icon: [], usable: () => true });
  expect(listModes(["minimap"], { minimap: map }, "ground", { e: 0, n: 0 }, [])).toEqual([]);
});
