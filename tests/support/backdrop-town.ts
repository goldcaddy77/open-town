// An invented town for the background's tests: a rectangle area, buildings and trees all round it, a wood
// to the north, roads and rising land. Seeded, so the same call gives the same town.
import type { BackdropInput } from "../../core/src/publish/backdrop";

type Pt = [number, number];

export const AREA_HALF: Pt = [220, 140];
export const AREA_RING: Pt[] = [
  [-AREA_HALF[0], -AREA_HALF[1]],
  [AREA_HALF[0], -AREA_HALF[1]],
  [AREA_HALF[0], AREA_HALF[1]],
  [-AREA_HALF[0], AREA_HALF[1]],
];

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const rect = (c: Pt, w: number, d: number, turn: number): Pt[] => {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(([a, b]) => [c[0] + a * w * cos - b * d * sin, c[1] + a * w * sin + b * d * cos] as Pt);
};

/** The land: a slope rising to the east and a ridge to the north, in metres above the area's ground. */
export const landOf = (e: number, n: number) =>
  0.012 * Math.max(0, e - 200) + 14 * Math.exp(-(((n - 900) / 400) ** 2));

export function inventedTown(buildings = 600, trees = 300, seed = 20261230): BackdropInput {
  const r = rng(seed);
  const out: BackdropInput = {
    area: [AREA_RING],
    buildings: [],
    trees: [],
    woods: [],
    roads: [],
    drawn: new Set(),
    restricted: new Set(),
  };
  for (let i = 0; i < buildings; i++) {
    // Most are well out, some inside the area (drawn by the area itself).
    const inside = i % 12 === 0;
    const at: Pt = inside
      ? [(r() * 2 - 1) * (AREA_HALF[0] - 15), (r() * 2 - 1) * (AREA_HALF[1] - 15)]
      : (() => {
          const a = r() * Math.PI * 2;
          const d = 240 + Math.sqrt(r()) * 1700;
          return [Math.cos(a) * d, Math.sin(a) * d] as Pt;
        })();
    const w = 4 + r() * 5;
    const d = 3.5 + r() * 4;
    const base = landOf(at[0], at[1]);
    const storeys = 1 + Math.floor(r() * 3);
    const eave = base + 2.7 * storeys + r();
    const id = `b${String(i).padStart(5, "0")}`;
    out.buildings.push({
      id,
      ring: rect(at, w, d, r() * Math.PI),
      base_m: base,
      eave_m: eave,
      top_m: eave + (r() < 0.2 ? 0.2 : 1.5 + r() * 2),
      outbuilding: r() < 0.1,
    });
    if (inside) (out.drawn as Set<string>).add(id);
  }
  for (let i = 0; i < trees; i++) {
    const a = r() * Math.PI * 2;
    const d = 200 + Math.sqrt(r()) * 1600;
    const id = `t${String(i).padStart(5, "0")}`;
    out.trees.push({
      id,
      at: [Math.cos(a) * d, Math.sin(a) * d],
      height_m: 6 + r() * 14,
      spread_m: 4 + r() * 6,
      conifer: r() < 0.3,
    });
  }
  // A wood to the north and a smaller one to the south-west.
  out.woods.push(
    {
      id: "w1",
      mean_height_m: 14,
      rings: [
        [
          [-300, 400],
          [350, 380],
          [420, 800],
          [-100, 900],
          [-380, 650],
        ],
      ],
    },
    {
      id: "w2",
      mean_height_m: 10,
      rings: [
        [
          [-900, -700],
          [-600, -720],
          [-640, -450],
          [-880, -430],
        ],
      ],
    },
  );
  out.roads.push(
    {
      id: "r1",
      width_m: 7.5,
      lines: [
        [
          [-600, 0],
          [-220, 0],
          [220, 4],
          [600, 4],
        ],
      ],
    },
    {
      id: "r2",
      width_m: 9,
      lines: [
        [
          [0, -500],
          [0, -140],
          [0, 140],
          [0, 500],
        ],
      ],
    },
  );
  return out;
}
