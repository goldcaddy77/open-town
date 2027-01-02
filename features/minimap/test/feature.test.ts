// The round map through a fake feature context: what it draws and when, what a tap does in each view, that it
// never touches the 3D scene, and what a frame costs while walking.
import { expect, test } from "bun:test";
import type { MapShapes } from "@opentown/engine";
import { ROUND_SIZE_PX } from "../src/config";
import { DARK, LIGHT } from "../src/draw";
import feature from "../src/feature";

type Calls = { fills: number; strokes: number; clears: number };

const none = (): MapShapes => ({ roads: [], buildings: [], water: [] });

function rig(shapes: MapShapes = none(), rough: MapShapes = none()) {
  const calls: Calls = { fills: 0, strokes: 0, clears: 0 };
  // The last picture drawn, as the colours set and the points traced, so two pictures can be compared.
  let picture: string[] = [];
  const g = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === "fill") return () => calls.fills++;
        if (k === "stroke") return () => calls.strokes++;
        if (k === "clearRect")
          return () => {
            calls.clears++;
            picture = [];
          };
        if (k === "moveTo" || k === "lineTo")
          return (x: number, y: number) => picture.push(`${String(k)} ${x.toFixed(2)} ${y.toFixed(2)}`);
        return () => {};
      },
      set: (_t, k, v) => {
        if (k === "fillStyle" || k === "strokeStyle") picture.push(`${String(k)} ${v}`);
        return true;
      },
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
    overviewRevision: 1,
    outline: [] as [number, number][][],
    extent: { minE: -500, maxE: 500, minN: -500, maxN: 500 },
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
      overview: () => ({ shapes: rough, revision: state.overviewRevision }),
      outline: () => state.outline,
      extent: () => state.extent,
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
  return { calls, state, instance, surface, attrs, needs, picture: () => picture.join("\n") };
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

/** A street running east to west in each of four superchunks of 800 m side by side, and a house beside each street. */
const roughTown = (): MapShapes => ({
  roads: [0, 1, 2, 3].map((i) => ({
    line: [
      [i * 800 + 100, 50],
      [i * 800 + 700, 50],
    ] as [number, number][],
    width: 10,
  })),
  buildings: [0, 1, 2, 3].map(
    (i) =>
      [
        [i * 800 + 300, 80],
        [i * 800 + 340, 80],
        [i * 800 + 340, 120],
        [i * 800 + 300, 120],
      ] as [number, number][],
  ),
  water: [],
});

test("overhead, every superchunk's streets and buildings are in the picture, though the near squares are not", () => {
  // Opened at the west end: the near squares (`shapes`) hold only the first superchunk's houses.
  const near = { ...none(), buildings: roughTown().buildings.slice(0, 1) };
  const { state, instance, picture } = rig(near, roughTown());
  state.view = "map";
  state.extent = { minE: 0, maxE: 3200, minN: -100, maxN: 300 };
  state.focus = { e: 100, n: 50, headingRad: 0 };
  instance.update(0.016);
  const drawn = picture();
  // The whole town is 3,200 m across, so the disc holds it with a margin: the streets at the far end are on the disc.
  const traced = drawn
    .split("\n")
    .filter((l) => l.startsWith("moveTo"))
    .map((l) => l.split(" ").slice(1).map(Number) as [number, number]);
  // The four streets are traced (a house under a pixel across is left out, as it always was), west end to east end.
  expect(traced.length).toBeGreaterThanOrEqual(4);
  const xs = traced.map((p) => p[0]!);
  const half = ROUND_SIZE_PX / 2;
  expect(Math.min(...xs)).toBeLessThan(half * 0.5);
  expect(Math.max(...xs)).toBeGreaterThan(half * 1.5);
  // Each of the four superchunks has a shape in its own quarter of the disc.
  for (let q = 0; q < 4; q++) {
    const lo = half * 0.25 + (q * half * 1.5) / 4;
    expect(xs.some((x) => x >= lo - 1 && x <= lo + (half * 1.5) / 4 + 1)).toBe(true);
  }
});

test("overhead, the picture is the same before and after near squares load", () => {
  const { state, instance, picture, calls } = rig(none(), roughTown());
  state.view = "map";
  state.extent = { minE: 0, maxE: 3200, minN: -100, maxN: 300 };
  instance.update(0.016);
  const before = picture();
  const drawn = calls.clears;
  // Near squares arrive: the walking outlines and their revision change, and nothing is drawn again.
  state.revision = 5;
  instance.update(0.1);
  expect(calls.clears).toBe(drawn);
  // Forced to draw again (a new rough file arrives), the picture is the same where the rough files are the same.
  state.overviewRevision = 2;
  instance.update(0.1);
  expect(calls.clears).toBe(drawn + 1);
  expect(picture()).toBe(before);
});

test("overhead, the town's outline is filled and the ground beyond it is paler; walking has neither", () => {
  const { state, instance, picture } = rig(none(), roughTown());
  state.outline = [
    [
      [0, -100],
      [3200, -100],
      [3200, 300],
      [0, 300],
    ],
  ];
  instance.update(0.016);
  expect(picture()).not.toContain(LIGHT.outside);
  state.view = "map";
  instance.update(0.016);
  const lines = picture().split("\n");
  expect(lines).toContain(`fillStyle ${LIGHT.outside}`);
  expect(lines.indexOf(`fillStyle ${LIGHT.outside}`)).toBeLessThan(
    lines.indexOf(`fillStyle ${LIGHT.ground}`),
  );
});

test("overhead in the dark draws the dark palette", () => {
  const { state, instance, picture } = rig(none(), roughTown());
  state.outline = [
    [
      [0, -100],
      [3200, -100],
      [3200, 300],
    ],
  ];
  state.view = "map";
  state.dark = true;
  instance.update(0.016);
  expect(picture()).toContain(`fillStyle ${DARK.outside}`);
  expect(picture()).not.toContain(LIGHT.outside);
});
