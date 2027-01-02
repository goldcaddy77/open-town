// The paddle mode through a fake feature context: launching on water, paddling, a swap of boat, a failed launch,
// leaving with no shore, and one press of Escape. Water is asked with `waterHeightAt` alone.
import { expect, test } from "bun:test";
import { THREE } from "@opentown/engine";
import feature from "../src/feature";

const start = { position: { e: 0, n: 0, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
type Instance = { enter(at: unknown): void; update(dt: number): boolean; exit(): void };

function rig(
  water: (e: number, n: number) => boolean,
  options: { boat?: "canoe" | "kayak"; taps?: number } = {},
) {
  const held = new Set<string>();
  const left: unknown[] = [];
  const hints: (string | null)[] = [];
  let taps = options.taps ?? 0;
  let action: { label: string; run(): void } | null = null;
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  camera.position.set(7, 1.7, -9);
  const scene = new THREE.Scene();
  const asked: [number, number][] = [];
  const ctx = {
    scene,
    camera,
    input: {
      look: () => [0, 0],
      held: (k: string) => held.has(k),
      setPads: () => {},
      taps: () => {
        const n = taps;
        taps = 0;
        return Array.from({ length: n }, () => ({ x: 1, y: 1 }));
      },
    },
    modes: { leave: (to: unknown) => left.push(to) },
    query: {
      waterHeightAt: (e: number, n: number) => {
        asked.push([e, n]);
        return water(e, n) ? 0 : null;
      },
      groundHeight: () => 0,
      inside: () => false,
      inArea: () => true,
    },
    ui: {
      setHint: (t: string | null) => hints.push(t),
      setAction: (a: { label: string; run(): void } | null) => {
        action = a;
      },
    },
    invalidate: () => {},
  };
  const inst = (feature as never as { setup(c: unknown, s: unknown): Instance }).setup(ctx, {
    eye_height_m: 1,
    boat: options.boat ?? "canoe",
  });
  return { inst, held, left, hints, scene, camera, asked, action: () => action, tap: () => taps++ };
}

const pond = (e: number, n: number) => Math.abs(e) < 30 && n > -30 && n < 40;
const run = (r: ReturnType<typeof rig>, seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) r.inst.update(1 / 60);
};

test("a start point at a pond puts the boat on it, shows its hull, and paddling moves it north over the water", () => {
  const r = rig(pond);
  r.inst.enter(start);
  expect(r.scene.children).toHaveLength(1);
  expect(r.hints.at(-1)).toContain("Canoe");
  r.held.add("paddle");
  run(r, 5);
  expect(-r.camera.position.z).toBeGreaterThan(2);
  expect(Math.abs(r.camera.position.x)).toBeLessThan(1e-6);
  expect(r.camera.position.y).toBe(1);
  // It asks the query and nothing else where the water is.
  expect(r.asked.length).toBeGreaterThan(0);
  r.inst.exit();
  expect(r.scene.children).toHaveLength(0);
});

test("a tap swaps the canoe and the kayak where the boat lies, and B does the same once per press", () => {
  const r = rig(pond);
  r.inst.enter(start);
  r.tap();
  r.inst.update(1 / 60);
  expect(r.hints.at(-1)).toContain("Kayak");
  expect(r.scene.children).toHaveLength(1);
  r.held.add("b");
  run(r, 1);
  expect(r.hints.at(-1)).toContain("Canoe");
  r.held.delete("b");
  r.inst.update(1 / 60);
  r.held.add("b");
  r.inst.update(1 / 60);
  expect(r.hints.at(-1)).toContain("Kayak");
});

test("the kayak is the boat when the town's setting says so", () => {
  const r = rig(pond, { boat: "kayak" });
  r.inst.enter(start);
  expect(r.hints.at(-1)).toContain("Kayak");
});

test("a swap where the other boat does not fit the water says so and keeps the boat", () => {
  // A channel the canoe's hull fits and the kayak's (a little longer) does not: its width is between the two hulls.
  const channel = (e: number, n: number) => Math.abs(e) < 0.85 && n > -30 && n < 40;
  const r = rig(channel, { boat: "canoe" });
  r.inst.enter(start);
  expect(r.hints.at(-1)).toContain("Canoe");
  r.tap();
  r.inst.update(1 / 60);
  expect(r.hints.at(-1)).toBe("There is no room here for the kayak.");
});

test("a start point with no water in reach puts the walker back where they were and says so", () => {
  const r = rig(() => false);
  r.inst.enter(start);
  expect(r.inst.update(0.016)).toBe(true);
  expect(r.left).toHaveLength(1);
  expect((r.left[0] as { position: unknown }).position).toEqual({ e: 7, n: 9, u: 0 });
  expect(r.hints.at(-1)).toBe("There is no water here to paddle on.");
  expect(r.scene.children).toHaveLength(0);
});

test("Leave boat puts the walker on the shore, and with no shore in reach the boat stays and says so", () => {
  const r = rig(pond);
  r.inst.enter(start);
  r.action()!.run();
  expect(r.left).toHaveLength(1);
  const to = (r.left[0] as { position: { e: number; n: number } }).position;
  expect(pond(to.e, to.n)).toBe(false);
  const all = rig(() => true);
  all.inst.enter(start);
  all.action()!.run();
  expect(all.left).toHaveLength(0);
  expect(all.hints.at(-1)).toBe("There is no shore close enough to land on.");
});

test("one press of Escape leaves once, however long it is held", () => {
  const r = rig(pond);
  r.inst.enter(start);
  r.held.add("escape");
  run(r, 1);
  expect(r.left).toHaveLength(1);
});
