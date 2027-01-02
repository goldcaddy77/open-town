// Levels of detail and the budget table, counted on the street scene with no browser.
import { expect, test } from "bun:test";
import { House } from "@opentown/contracts";
import { FACADE_FULL, facadeLayerSize, LAYER_COUNT } from "../src/render/atlas";
import { PHONE_SKY_WIDTH, skySize } from "../src/render/sky";
import {
  BUDGET,
  budgetRows,
  countScene,
  frameRates,
  geometryMemory,
  HYSTERESIS_M,
  houseGroups,
  levelAt,
  longestFrame,
  partsText,
  perfText,
  SMALL,
  splitTriangles,
  textureMemory,
  walkRates,
} from "../src/scene";
import { loadScene } from "./scenes";

test("levels start at 60 m and 150 m, with ten metres of hysteresis", () => {
  expect([0, 59, 60, 149, 150, 400].map((d) => levelAt(d))).toEqual([0, 0, 1, 1, 2, 2]);
  expect(HYSTERESIS_M).toBe(10);
  // Moving out, the level holds until 5 m past the edge; moving in, until 5 m inside it.
  expect(levelAt(64, 0)).toBe(0);
  expect(levelAt(65, 0)).toBe(1);
  expect(levelAt(56, 1)).toBe(1);
  expect(levelAt(54, 1)).toBe(0);
  expect(levelAt(154, 1)).toBe(1);
  expect(levelAt(155, 1)).toBe(2);
  expect(levelAt(146, 2)).toBe(2);
  expect(levelAt(144, 2)).toBe(1);
});

const { houses } = loadScene("street");
const PHONE = BUDGET.draw_calls.phone;

for (const level of [0, 1, 2] as const) {
  test(`street at level ${level}: every home and the scene are inside the phone budgets`, () => {
    const c = countScene(houses, () => level);
    for (const n of c.homes) expect(n).toBeLessThanOrEqual(BUDGET.home_triangles[level]);
    expect(c.triangles).toBeLessThanOrEqual(BUDGET.triangles.phone);
    expect(c.drawCalls).toBeLessThanOrEqual(PHONE);
    expect(c.geometryBytes).toBeLessThanOrEqual(BUDGET.geometry_mb * 1024 * 1024);
  });
}

test("a home at 200 m is under its cap, and detail thins as the level rises", () => {
  const c = countScene(houses, () => levelAt(200));
  expect(c.levels.every((l) => l === 2)).toBe(true);
  for (const n of c.homes) expect(n).toBeLessThanOrEqual(200);
  const t = [0, 1, 2].map((l) => countScene(houses, () => l as 0 | 1 | 2).triangles);
  expect(t[1]!).toBeLessThan(t[0]!);
  expect(t[2]!).toBeLessThan(t[1]!);
});

test("inner hysteresis edges hold, and a long jump skips a level", () => {
  expect(levelAt(55, 1)).toBe(1);
  expect(levelAt(145, 2)).toBe(2);
  expect(levelAt(200, 0)).toBe(2);
  expect(levelAt(0, 2)).toBe(0);
});

test("budgetRows lists every row of the table, phone and desktop limits, min and max rows", () => {
  const none = budgetRows({}, true);
  expect(none.every((r) => r.value === null && r.ok === null)).toBe(true);
  expect(none.map((r) => r.row)).toEqual([
    "transfer, first view (KB)",
    "transfer, area (KB)",
    "shell script (KB)",
    "first frame (s)",
    "full detail within 60 m (s)",
    "full detail, everything (s)",
    "tasks over 50 ms",
    "draw calls, phone",
    "triangles, phone",
    "triangles, shadow pass",
    "triangles per home, L0",
    "triangles per home, L1",
    "triangles per home, L2",
    "geometry memory (MB)",
    "texture memory (MB)",
    "first frame shader compile (ms)",
    "frame rate, middle (fps)",
    "frame rate, slowest 5% (fps)",
    "longest frame while walking (ms)",
  ]);
  const limit = (rows: ReturnType<typeof budgetRows>, name: string) => rows.find((r) => r.row === name)!;
  expect(limit(budgetRows({}, false), "draw calls, desktop").limit).toBe(250);
  expect(limit(none, "draw calls, phone").limit).toBe(120);
  const m = budgetRows({ drawCalls: 121, fpsMiddle: 29, longTasksOver50: 0, detailAllS: 10 }, true);
  expect(limit(m, "draw calls, phone").ok).toBe(false);
  expect(limit(m, "frame rate, middle (fps)").ok).toBe(false);
  expect(limit(m, "frame rate, middle (fps)").kind).toBe("min");
  expect(limit(m, "tasks over 50 ms").ok).toBe(true);
  expect(limit(m, "full detail, everything (s)").ok).toBe(true);
  expect(limit(budgetRows({ fpsMiddle: 30 }, true), "frame rate, middle (fps)").ok).toBe(true);
});

test("level 1 draws a window, door and garage door as one card each, and drops small parts and rails", () => {
  const withKinds = houses.filter((h) => h.house.parts.some(({ part }) => part.kind === "window"));
  expect(withKinds.length).toBeGreaterThan(0);
  for (const h of withKinds) {
    const g = houseGroups(h.house, h.box, h.placed, 1);
    for (const group of g.filter((x) => ["window", "door"].includes(x.kind)))
      expect(group.tris.length).toBe(6);
    // A garage door card drops its panel lines and keeps the foundation skirt, so it is lighter than the door drawn in full.
    const tris = (gs: typeof g) =>
      gs.filter((x) => x.kind === "garage_door").reduce((n, x) => n + x.tris.length, 0);
    expect(tris(g)).toBeLessThanOrEqual(tris(houseGroups(h.house, h.box, h.placed, 0)));
    expect(g.some((x) => SMALL.has(x.kind))).toBe(false);
  }
  for (const h of houses) {
    const full = houseGroups(h.house, h.box, h.placed, 0);
    const card = houseGroups(h.house, h.box, h.placed, 1);
    for (const kind of ["porch", "deck"]) {
      const a = full.filter((x) => x.kind === kind).reduce((n, x) => n + x.tris.length, 0);
      const b = card.filter((x) => x.kind === kind).reduce((n, x) => n + x.tris.length, 0);
      expect(b).toBeLessThanOrEqual(a);
      if (a > 0) expect(b).toBeLessThan(a);
    }
  }
});

const near = (a: number, b: number, tol = 1e-5) => expect(Math.abs(a - b)).toBeLessThan(tol);

test("texture memory counts uploaded bytes, says whether render targets are in, and is null when unreadable", () => {
  // 1024 x 1024 RGBA with a full mip chain is 4 MB and a third.
  const image = textureMemory([{ width: 1024, height: 1024, bytesPerPixel: 4, mips: true }])!;
  near(image.mb, (4 * 4) / 3);
  expect(image.note).toBe("images only");
  // A 2048 square depth map and a 390 x 780 buffer at four samples, both targets.
  const all = textureMemory([
    { width: 2048, height: 2048, bytesPerPixel: 4, target: true },
    { width: 390, height: 780, bytesPerPixel: 8, samples: 4, target: true },
  ])!;
  near(all.mb, 16 + (390 * 780 * 8 * 4) / 1048576);
  expect(all.note).toBe("images and render targets");
  expect(textureMemory([{ width: 64, height: 64, bytesPerPixel: 4, samples: 0 }])).toBeNull();
  expect(textureMemory([{ width: 64, height: 64, bytesPerPixel: 4, layers: 6 }])!.mb).toBe(
    (64 * 64 * 4 * 6) / 1048576,
  );
  expect(textureMemory([{ width: Number.NaN, height: 8, bytesPerPixel: 4 }])).toBeNull();
  expect(
    textureMemory([
      { width: 8, height: 8, bytesPerPixel: 4 },
      { width: 0, height: 8, bytesPerPixel: 4 },
    ]),
  ).toBeNull();
  expect(
    budgetRows({ textureMb: 75, textureNote: "images only" }, true).find(
      (r) => r.row === "texture memory (MB)",
    ),
  ).toMatchObject({
    value: 75,
    ok: false,
    note: "images only",
  });
  expect(budgetRows({}, true).find((r) => r.row === "texture memory (MB)")!.value).toBeNull();
});

test("geometry memory adds every buffer, and is null when one cannot be read", () => {
  // 1,048,576 float positions of 3 values, and 3 million 32-bit indices.
  near(
    geometryMemory([
      { count: 1_048_576, itemSize: 3, bytesPer: 4 },
      { count: 3_145_728, itemSize: 1, bytesPer: 4 },
    ])!,
    12 + 12,
  );
  expect(geometryMemory([])).toBe(0);
  expect(geometryMemory([{ count: Number.NaN, itemSize: 3, bytesPer: 4 }])).toBeNull();
  expect(geometryMemory([{ count: -1, itemSize: -1, bytesPer: 4 }])).toBeNull();
});

test("the shadow pass is split out of the triangle count", () => {
  expect(splitTriangles(379_080, false, null)).toEqual({ picture: 379_080, shadow: null });
  expect(splitTriangles(474_702, true, 379_080)).toEqual({ picture: 379_080, shadow: 95_622 });
  expect(splitTriangles(474_702, true, null)).toEqual({ picture: null, shadow: null });
  expect(splitTriangles(100, true, 120)).toEqual({ picture: 120, shadow: 0 });
  const rows = budgetRows({ triangles: 379_080, shadowTriangles: 95_622 }, true);
  expect(rows.find((r) => r.row === "triangles, phone")).toMatchObject({ value: 379_080, ok: false });
  expect(rows.find((r) => r.row === "triangles, shadow pass")).toMatchObject({
    value: 95_622,
    limit: null,
    ok: null,
  });
  expect(budgetRows({}, true).find((r) => r.row === "triangles, shadow pass")!.value).toBeNull();
});

test("frame rate is the middle frame and the slowest 5% over the last ten seconds", () => {
  // 100 frames: 95 of 20 ms and 5 of 100 ms, all inside the window.
  const frames = [
    ...Array.from({ length: 95 }, (_, i) => ({ at: 1000 + i * 20, ms: 20 })),
    ...Array.from({ length: 5 }, (_, i) => ({ at: 3000 + i * 100, ms: 100 })),
  ];
  const r = frameRates(frames, 4000)!;
  expect(r.middle).toBe(50);
  expect(r.slow).toBe(10);
  // A frame older than ten seconds is left out.
  const old = frameRates([{ at: 0, ms: 500 }, ...frames], 10_500)!;
  expect(old.middle).toBe(50);
  expect(frameRates([{ at: 0, ms: 500 }], 20_000)).toBeNull();
  expect(frameRates([], 1000)).toBeNull();
  expect(frameRates([{ at: 5, ms: Number.NaN }], 10)).toBeNull();
  const row = budgetRows({ fpsMiddle: 50, fpsSlow: 19 }, true).find(
    (x) => x.row === "frame rate, slowest 5% (fps)",
  )!;
  expect(row.ok).toBe(false);
  expect(row.kind).toBe("min");
});

test("a zero-length frame sample is dropped and does not blank the frame rate", () => {
  const frames = [
    { at: 1000, ms: 0 },
    ...Array.from({ length: 20 }, (_, i) => ({ at: 1010 + i * 20, ms: 20 })),
  ];
  expect(frameRates(frames, 2000)).toEqual({ middle: 50, slow: 50 });
  // Only zero-length samples leave nothing to read, and a negative time is still a fault.
  expect(frameRates([{ at: 1000, ms: 0 }], 2000)).toBeNull();
  expect(frameRates([...frames, { at: 1500, ms: -3 }], 2000)).toBeNull();
});

test("the last walk's numbers are still there a minute after the walker stops, at every tick between", () => {
  // Ten seconds of walking at 60 fps, the last frame slow (a stop, a slow frame at the very end).
  const walk = [
    ...Array.from({ length: 599 }, (_, i) => ({ at: 1000 + i * 16.7, ms: 16.7 })),
    { at: 10_980, ms: 40 },
  ];
  let shown = walkRates(walk, 11_000, null);
  expect(shown).toEqual({ middle: 1000 / 16.7, slow: 1000 / 16.7 });
  const walked = shown;
  // The 1-second tick runs for a minute with no new frame: the numbers never move, whatever the window would hold.
  for (let now = 12_000; now <= 71_000; now += 50) {
    shown = walkRates(walk, now, shown);
    expect(shown).toEqual(walked);
  }
  // A new walk replaces them; with no walk yet there is nothing to show.
  const next = Array.from({ length: 5 }, (_, i) => ({ at: 80_000 + i * 50, ms: 50 }));
  expect(walkRates(next, 81_000, shown)).toEqual({ middle: 20, slow: 20 });
  expect(walkRates([], 1000, null)).toBeNull();
  expect(walkRates([], 90_000, walked)).toEqual(walked);
});

test("first frame compile time and triangles per home fill their rows", () => {
  const rows = budgetRows({ compileMs: 1200, homeTriangles: [11_000, 1_600, 150] }, true);
  const get = (n: string) => rows.find((r) => r.row === n)!;
  expect(get("first frame shader compile (ms)")).toMatchObject({ value: 1200, ok: false });
  expect(get("triangles per home, L0").value).toBe(11_000);
  expect(get("triangles per home, L1").ok).toBe(false);
  expect(get("triangles per home, L2").ok).toBe(true);
  expect(get("geometry memory (MB)").value).toBeNull();
});

test("the copied text names the device and pixel ratio, and says not measured for a missing value", () => {
  const text = perfText(
    budgetRows({ compileMs: 800, triangles: 1000, textureMb: 20.25, textureNote: "images only" }, true),
    {
      name: "Test phone",
      pixelRatio: 3,
    },
  );
  const lines = text.split("\n");
  expect(lines[0]).toBe("Test phone, pixel ratio 3");
  expect(lines).toContain("first frame shader compile (ms): 800 of 1000");
  expect(lines).toContain("texture memory (MB): 20.3 of 24 (images only)");
  expect(lines).toContain("triangles, shadow pass: not measured");
  expect(lines).toContain("geometry memory (MB): not measured of 48");
  expect(lines.length).toBe(1 + budgetRows({}, true).length);
});

test("a stable table says measured for timing rows and keeps scene counts", () => {
  const rows = budgetRows(
    {
      compileMs: 812.4,
      fpsMiddle: 41,
      fpsSlow: 22,
      triangles: 1000,
      shadowTriangles: 40,
      textureMb: 20,
      textureNote: "images only",
    },
    true,
  );
  const lines = perfText(rows, { name: "Some phone", pixelRatio: 2 }, true).split("\n");
  expect(lines[0]).toBe("device, pixel ratio 2");
  expect(lines).toContain("first frame shader compile (ms): measured of 1000");
  expect(lines.some((l) => l.startsWith("frame rate") && l.includes("measured"))).toBe(true);
  expect(lines).toContain("triangles, phone: 1000 of 350000 (picture, without shadows)");
  expect(lines).toContain("geometry memory (MB): not measured of 48");
});

test("the picture note is only said where the shadow pass was left out", () => {
  const note = (m: Parameters<typeof budgetRows>[0]) =>
    budgetRows(m, true).find((r) => r.row === "triangles, phone")!.note;
  expect(note({ triangles: 10 })).toBeUndefined();
  expect(note({ triangles: 10, shadowTriangles: 3 })).toBe("picture, without shadows");
});

// A home with a window every 2.6 m on two floors of every side: 88 windows, more than any real one has.
const windowSides = [
  ["front", 13],
  ["back", 13],
  ["left", 9],
  ["right", 9],
] as const;
const windowy = House.parse({
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: windowSides.flatMap(([side, n]) =>
    [1, 4].flatMap((v) =>
      Array.from({ length: n }, (_, i) => ({
        part: {
          kind: "window",
          id: `${side}.${v}.${i}`,
          side,
          u: 1 + i * 2.6,
          v,
          w: 1.1,
          h: 1.4,
          type: "double_hung",
          units: 1,
          trim: true,
          sill: true,
          shutters: false,
          finish: "trim",
        },
        p: ["measured", "high", "survey", "own"],
      })),
    ),
  ),
  issues: [],
});
const windowyBox = { width_m: 36, depth_m: 26, height_m: 7.5 };
const windowGroups = (lowPower: boolean) =>
  houseGroups(windowy, windowyBox, undefined, 0, lowPower).filter((g) => g.kind === "window");
const trisOf = (lowPower: boolean) =>
  houseGroups(windowy, windowyBox, undefined, 0, lowPower).reduce((n, g) => n + g.tris.length / 3, 0);

test("the worst home up close is held to 1,500 triangles on a phone and 2,500 on a desktop", () => {
  expect(trisOf(true)).toBeLessThanOrEqual(1500);
  expect(trisOf(false)).toBeLessThanOrEqual(2500);
  expect(trisOf(true)).toBeLessThan(trisOf(false));
});

test("on a phone no window part has a side face, and on a desktop its frame does", () => {
  // One house per wall, its window mulled, lited and shuttered. A flat face lies in its wall's plane, so every
  // triangle of the window holds one coordinate (the wall's normal axis) the same; a jamb or sill side face
  // varies in it. The axis is found from the whole window, never from one triangle.
  const faces = (side: (typeof windowSides)[number][0], low: boolean) => {
    const h = House.parse({
      ...windowy,
      parts: [
        {
          part: {
            ...(windowy.parts[0]!.part as object),
            id: `one.${side}`,
            side,
            units: 2,
            lites: "6/6",
            shutters: true,
          },
          p: ["measured", "high", "survey", "own"],
        },
      ],
    });
    const out: (readonly number[])[][] = [];
    for (const g of houseGroups(h, windowyBox, undefined, 0, low).filter((x) => x.kind === "window"))
      for (let t = 0; t < g.tris.length; t += 3) out.push(g.tris.slice(t, t + 3));
    return out;
  };
  const flatAxes = (tris: (readonly number[])[][]) =>
    [0, 2].filter((k) => tris.every((t) => t.every((v) => Math.abs(v[k]! - t[0]![k]!) < 1e-9)));
  for (const [side] of windowSides) {
    const phone = faces(side, true);
    expect(phone.length).toBeGreaterThan(0);
    // Every face sits in a plane facing the wall's normal: one axis all faces are flat in.
    expect(flatAxes(phone)).toHaveLength(1);
    // A desktop frame has side faces: no one axis holds them all.
    expect(flatAxes(faces(side, false))).toHaveLength(0);
  }
});

// What the invented town holds on a phone, as the page uploads it. The facade array and the photographed sky are
// the two that changed; the rest (the shadow map, the 2048 x 768 picture and the small textures) is what is left of
// the 104.4 MB the 2026-12-30 trace measured once those two at full size are taken out.
const bigTwoMb = (lowPower: boolean) => {
  const f = facadeLayerSize(lowPower);
  const sky = skySize(lowPower, 3072, 1536);
  return textureMemory([
    { width: f.width, height: f.height, bytesPerPixel: 4, mips: true, layers: LAYER_COUNT },
    { width: sky.width, height: sky.height, bytesPerPixel: 4, mips: !lowPower },
  ])!.mb;
};
const REST_MB = 104.4 - bigTwoMb(false);
const phoneTextureMb = (lowPower: boolean) => REST_MB + bigTwoMb(lowPower);

test("at full size the facade array and the sky hold about 70% of the phone's 104.4 MB", () => {
  expect(FACADE_FULL.width * FACADE_FULL.height).toBe(384 * 512);
  expect(PHONE_SKY_WIDTH).toBe(1536);
  expect(bigTwoMb(false) / 104.4).toBeGreaterThan(0.65);
  expect(bigTwoMb(false) / 104.4).toBeLessThan(0.8);
});

test("texture memory of the invented town at phone size is under half of what it was", () => {
  const before = phoneTextureMb(false);
  const after = phoneTextureMb(true);
  near(before, 104.4, 1e-9);
  expect(after).toBeLessThan(before / 2);
  // The held figure for a phone now; the limit in BUDGET is 24 and what is left is named in docs/detail.md.
  expect(after).toBeLessThan(50);
});

test("the longest frame of a walk names what ran in it, and the time no part accounts for", () => {
  const walk = [
    { at: 100, ms: 16, parts: [["draw", 10]] as const },
    {
      at: 350,
      ms: 250,
      parts: [
        ["ground", 180],
        ["trees", 30],
        ["draw", 10],
      ] as const,
    },
    { at: 370, ms: 20 },
  ];
  const worst = longestFrame(walk)!;
  expect(worst.ms).toBe(250);
  expect(worst.parts).toEqual([
    ["ground", 180],
    ["trees", 30],
    ["outside the frame", 30],
    ["draw", 10],
  ]);
  expect(partsText([...worst.parts, ["moving", 0.4]])).toBe(
    "ground 180, trees 30, outside the frame 30, draw 10",
  );
  // A frame whose parts were not timed is all outside; no frames, or an unreadable one, gives nothing.
  expect(longestFrame([{ at: 1, ms: 40 }])).toEqual({ ms: 40, parts: [["outside the frame", 40]] });
  expect(longestFrame([])).toBeNull();
  expect(longestFrame([{ at: 1, ms: Number.NaN }])).toBeNull();
});

test("the longest frame row is reported with its parts, and a stable table drops the parts that change", () => {
  const rows = budgetRows({ longestFrameMs: 250, longestFrameParts: "ground 180" }, true);
  const row = rows.find((r) => r.row === "longest frame while walking (ms)")!;
  expect(row).toMatchObject({ value: 250, limit: null, ok: null, note: "ground 180" });
  const device = { name: "Test phone", pixelRatio: 3 };
  expect(perfText(rows, device)).toContain("longest frame while walking (ms): 250 (ground 180)");
  expect(perfText(rows, device, true)).toContain("longest frame while walking (ms): measured");
});
