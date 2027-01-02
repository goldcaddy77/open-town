// The round map through a fake feature context: what it draws and when, what a tap does in each view, that it
// never touches the 3D scene, and what a frame costs while walking.
import { expect, test } from "bun:test";
import type { MapShapes } from "@opentown/engine";
import { ROUND_SIZE_PX } from "../src/config";
import feature from "../src/feature";

type Calls = { fills: number; strokes: number; clears: number };

function rig(shapes: MapShapes = { roads: [], buildings: [], water: [] }) {
  const calls: Calls = { fills: 0, strokes: 0, clears: 0 };
  const g = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === "fill") return () => calls.fills++;
        if (k === "stroke") return () => calls.strokes++;
        if (k === "clearRect") return () => calls.clears++;
        return () => {};
      },
      set: () => true,
    },
  );
  const attrs: Record<string, string> = {};
  const surface = {
    width: 0,
    height: 0,
    getContext: () => g,
    setAttribute: (k: string, v: string) => {
      attrs[k] = v;
    },
  } as unknown as HTMLCanvasElement;
  const needs: unknown[] = [];
  const state = {
    view: "street" as "street" | "map",
    focus: { e: 0, n: 0, headingRad: 0 },
    taps: 0,
    opened: 0,
    revision: 1,
    dark: false,
    settings: { radiusM: 200, sizePx: 120, shown: true, turns: true },
  };
  const untouchable = new Proxy({}, { get: () => assertNever() });
  const ctx = {
    // Any use of the 3D scene or camera fails the test: the round map adds no 3D pass.
    scene: untouchable,
    camera: untouchable,
    renderer: untouchable,
    town: { manifest: {} },
    map: {
      surface,
      get dark() {
        return state.dark;
      },
      settings: () => state.settings,
      shapes: () => shapes,
      revision: () => state.revision,
      extent: () => ({ minE: -500, maxE: 500, minN: -500, maxN: 500 }),
      view: () => state.view,
      focus: () => state.focus,
      tapped: () => {
        const t = state.taps;
        state.taps = 0;
        return t;
      },
      need: (part: unknown) => needs.push(part),
      openOverhead: () => {
        state.opened++;
      },
    },
  };
  const instance = feature.setup(ctx as never, {} as never);
  instance.enter({} as never);
  return { calls, state, instance, surface, attrs, needs };
}

function assertNever(): never {
  throw new Error("the round map touched the 3D scene");
}

const town = (n: number): MapShapes => ({
  roads: Array.from({ length: n / 10 }, (_, i) => ({
    line: [
      [-300 + i * 13, -300],
      [-300 + i * 13, 300],
    ] as [number, number][],
    width: 7,
  })),
  buildings: Array.from({ length: n }, (_, i) => {
    const e = -400 + (i % 50) * 16;
    const nn = -400 + Math.floor(i / 50) * 16;
    return [
      [e, nn],
      [e + 10, nn],
      [e + 10, nn + 8],
      [e, nn + 8],
    ] as [number, number][];
  }),
  water: [],
});

test("it draws once where you stand, and not again until you move or turn a pixel", () => {
  const { calls, state, instance } = rig(town(50));
  instance.update(0.016);
  expect(calls.fills).toBeGreaterThan(0);
  const drawn = { ...calls };
  for (let i = 0; i < 100; i++) instance.update(0.016);
  expect(calls).toEqual(drawn);
  state.focus = { e: 5, n: 0, headingRad: 0 };
  instance.update(0.016);
  expect(calls.fills).toBeGreaterThan(drawn.fills);
  const moved = calls.fills;
  state.focus = { e: 5, n: 0, headingRad: 0.2 };
  instance.update(0.016); // too soon after the last drawing
  expect(calls.fills).toBe(moved);
  instance.update(0.05);
  expect(calls.fills).toBeGreaterThan(moved);
});

test("a tap while walking opens the overhead view once; overhead it does nothing", () => {
  const { state, instance } = rig();
  state.taps = 1;
  instance.update(0.016);
  expect(state.opened).toBe(1);
  instance.update(0.016);
  expect(state.opened).toBe(1);
  state.view = "map";
  state.taps = 1;
  instance.update(0.016);
  expect(state.opened).toBe(1);
});

test("overhead it shows the whole town and follows the middle of the screen", () => {
  const { calls, state, instance } = rig(town(50));
  state.view = "map";
  state.focus = { e: 100, n: 100, headingRad: 1 };
  instance.update(0.016);
  const first = calls.fills;
  expect(first).toBeGreaterThan(0);
  instance.update(0.016);
  expect(calls.fills).toBe(first);
  state.focus = { e: 300, n: 100, headingRad: 1 };
  instance.update(0.05);
  expect(calls.fills).toBeGreaterThan(first);
});

test("new outlines from a far square are drawn in when they arrive", () => {
  const { calls, state, instance } = rig(town(50));
  instance.update(0.016);
  const before = calls.fills;
  state.revision = 2;
  instance.update(0.05);
  expect(calls.fills).toBeGreaterThan(before);
});

test("a map with nothing loaded yet still draws the ground and the mark", () => {
  const { calls, instance } = rig();
  instance.update(0.016);
  expect(calls.clears).toBe(1);
  expect(calls.fills).toBeGreaterThan(0);
});

test("walking and turning through a town of 2,000 buildings costs under 1 ms a frame on average", () => {
  const { state, instance } = rig(town(2000));
  // The first draw reads the outlines once; the cost that counts is the frames after it.
  instance.update(0.016);
  const frames = 600;
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) {
    // Every frame moves and turns past a pixel, so every frame is drawn: the worst case of a walk.
    state.focus = { e: i * 3, n: Math.sin(i / 20) * 200, headingRad: i * 0.05 };
    instance.update(0.05);
  }
  const perFrameMs = (performance.now() - t0) / frames;
  expect(perFrameMs).toBeLessThan(1);
});

test("it asks for the squares the disc shows: 200 m round you while walking, the whole town overhead", () => {
  const { state, instance, needs } = rig();
  state.focus = { e: 40, n: -25, headingRad: 1 };
  instance.update(0.016);
  expect(needs.at(-1)).toEqual({ e: 40, n: -25, radiusM: 200 });
  state.view = "map";
  instance.update(0.016);
  expect(needs.at(-1)).toBe("whole");
});

test("the label says a tap opens the overhead view only while walking", () => {
  const { state, instance, attrs } = rig();
  instance.update(0.016);
  expect([attrs.role, attrs["aria-label"]]).toEqual([
    "button",
    "Map of the 200 metres around you. Tap to see the town from above.",
  ]);
  state.view = "map";
  instance.update(0.016);
  expect([attrs.role, attrs.tabindex]).toEqual(["img", "-1"]);
  expect(attrs["aria-label"]).not.toContain("Tap");
});

test("its size is the size the stylesheet gives the canvas and the stick", async () => {
  const css = await Bun.file(new URL("../../../site/src/style.css", import.meta.url)).text();
  const size = /--round-size:\s*(\d+)px/.exec(css)?.[1];
  expect(Number(size)).toBe(ROUND_SIZE_PX);
});

test("a new radius, size or turning is drawn at once, and a hidden map draws and reads nothing", () => {
  const { calls, state, instance, surface, needs, attrs } = rig(town(50));
  instance.update(0.016);
  const first = calls.fills;
  state.settings = { ...state.settings, radiusM: 300 };
  instance.update(0.001); // well inside the redraw gap
  expect(calls.fills).toBeGreaterThan(first);
  expect(needs.at(-1)).toMatchObject({ radiusM: 300 });
  expect(attrs["aria-label"]).toContain("300 metres");
  const second = calls.fills;
  state.settings = { ...state.settings, sizePx: 80 };
  instance.update(0.001);
  expect(surface.width).toBe(80);
  expect(calls.fills).toBeGreaterThan(second);
  const hiddenAt = needs.length;
  state.settings = { ...state.settings, shown: false };
  const third = calls.fills;
  instance.update(0.1);
  expect(calls.fills).toBe(third);
  expect(needs.length).toBe(hiddenAt);
  state.settings = { ...state.settings, shown: true };
  instance.update(0.001);
  expect(calls.fills).toBeGreaterThan(third);
});

test("with the map kept north up, turning in place still draws the turning mark", () => {
  const { calls, state, instance } = rig(town(50));
  state.settings = { ...state.settings, turns: false };
  instance.update(0.016);
  const drawn = calls.fills;
  state.focus = { e: 0, n: 0, headingRad: 1 };
  instance.update(0.1);
  expect(calls.fills).toBeGreaterThan(drawn);
});
