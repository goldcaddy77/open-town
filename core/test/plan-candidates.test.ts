// The look-alike scorer: pure, invented town, no database. It must group identical homes, call a pair a record
// match only inside the record test, always name the proof still missing, and write nothing.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HomeLook,
  planCandidates,
  renderGroups,
  runPlanCandidates,
} from "../src/compose/plan-candidates";

const rect = (x: number, w: number, d: number): [number, number][] => [
  [x, 0],
  [x + w, 0],
  [x + w, d],
  [x, d],
  [x, 0],
];
const home = (id: string, over: Partial<HomeLook> = {}): HomeLook => ({
  id,
  ring: rect(0, 12, 8),
  eave_m: 6,
  peak_m: 9,
  floors: 2,
  year: 1925,
  ...over,
});

test("identical homes group and a different one does not", () => {
  const groups = planCandidates([
    home("a"),
    home("b", { ring: rect(30, 12, 8) }),
    home("c", { ring: rect(60, 20, 14), eave_m: 9, peak_m: 12, floors: 3 }),
  ]);
  expect(groups.map((g) => g.homes)).toEqual([["a", "b"]]);
  expect(groups[0]!.pairs[0]!.verdict).toBe("a match on the record");
});

test("a footprint of another shape does not group, mirrored copies do", () => {
  const ell: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 4],
    [5, 4],
    [5, 8],
    [0, 8],
    [0, 0],
  ];
  const mirrored: [number, number][] = [
    [40, 0],
    [30, 0],
    [30, 4],
    [35, 4],
    [35, 8],
    [40, 8],
    [40, 0],
  ];
  expect(planCandidates([home("a"), home("e", { ring: ell })])).toEqual([]);
  expect(
    planCandidates([home("l", { ring: ell }), home("r", { ring: mirrored })]).map((g) => g.homes),
  ).toEqual([["l", "r"]]);
});

test("a pair just outside the record test is only alike, at each limit", () => {
  const verdict = (b: Partial<HomeLook>) => planCandidates([home("a"), home("b", b)])[0]!.pairs[0]!;
  // Width: 12 against 12.24 is 1.96% off (on the record); 12.26 is 2.12% off.
  expect(verdict({ ring: rect(30, 12.24, 8) }).verdict).toBe("a match on the record");
  const wide = verdict({ ring: rect(30, 12.26, 8) });
  expect(wide.verdict).toBe("only alike");
  expect(wide.record_gaps[0]).toContain("width differs by 2.1%");
  // Heights: 15 cm is on the record, 16 cm is not.
  expect(verdict({ eave_m: 6.15 }).verdict).toBe("a match on the record");
  expect(verdict({ eave_m: 6.16 }).verdict).toBe("only alike");
  expect(verdict({ peak_m: 9.16 }).record_gaps).toEqual(["peak differs by 16 cm, the record allows 15 cm"]);
  // Floors, and a number missing from the record, are never a match.
  expect(verdict({ floors: 3 }).verdict).toBe("only alike");
  expect(verdict({ floors: null }).record_gaps).toEqual(["number of floors is not on the record for both"]);
  expect(verdict({ eave_m: null }).verdict).toBe("only alike");
});

test("every pair prints the proof still missing, even on the record", () => {
  const groups = planCandidates([
    home("a"),
    home("b", { ring: rect(30, 12, 8) }),
    home("c", { peak_m: 9.5 }),
  ]);
  const pairs = groups.flatMap((g) => g.pairs);
  expect(pairs.length).toBe(3);
  for (const p of pairs) {
    expect(p.missing).toContain("a person's word that they are the same build");
    expect(p.missing).toContain("windows and doors that match in a photo we may use");
  }
  const text = renderGroups(groups);
  expect(text.match(/still missing: /g)?.length).toBe(3);
  expect(text).toContain("only alike");
  expect(text).toContain("a match on the record");
});

test("a missing, repeated, tiny or far-apart-in-time home never forms a group", () => {
  expect(planCandidates([])).toEqual([]);
  expect(renderGroups([])).toBe("no look-alike homes\n");
  expect(planCandidates([home("a")])).toEqual([]);
  expect(() => planCandidates([home("a"), home("a")])).toThrow("listed twice");
  expect(planCandidates([home("a"), home("b", { year: 1960 })])).toEqual([]);
  expect(
    planCandidates([
      home("a", {
        ring: [
          [0, 0],
          [1, 1],
        ],
      }),
      home("b"),
    ]),
  ).toEqual([]);
});

test("different widths or heights do not group even at the same depth", () => {
  const big = { ring: rect(30, 36, 8), eave_m: 14, peak_m: 17, floors: 5 };
  expect(planCandidates([home("a"), home("b", big)])).toEqual([]);
  expect(planCandidates([home("a"), home("b", { ring: rect(30, 36, 8) })])).toEqual([]);
  expect(planCandidates([home("a"), home("b", { eave_m: 8, peak_m: 11 })])).toEqual([]);
  // A pair with heights unknown still groups, as only alike.
  expect(planCandidates([home("a"), home("b", { eave_m: null })])[0]!.pairs[0]!.verdict).toBe("only alike");
});

test("exactly 2% off in width is still on the record", () => {
  const g = planCandidates([home("a"), home("b", { ring: rect(30, 11.76, 8) })]);
  expect(g[0]!.pairs[0]!.verdict).toBe("a match on the record");
});

test("the front bearing sets which side is the width", () => {
  // Deeper than wide when seen from a front facing north: 8 wide, 12 deep.
  const lot = (x: number, w: number, d: number): [number, number][] => rect(x, w, d);
  const a = home("a", { ring: lot(0, 8, 12), front_bearing_deg: 0 });
  const b = home("b", { ring: lot(30, 8, 12), front_bearing_deg: 0 });
  const [p] = planCandidates([a, b])[0]!.pairs;
  expect(p!.figures.width_m).toEqual([8, 8]);
  expect(p!.figures.depth_m).toEqual([12, 12]);
  // The same house turned a quarter turn, its front facing east, measures the same.
  const turned = home("c", { ring: rect(60, 12, 8), front_bearing_deg: 90 });
  const [q] = planCandidates([a, turned])[0]!.pairs;
  expect(q!.figures.width_m).toEqual([8, 8]);
  expect(q!.verdict).toBe("a match on the record");
});

test("a missing field prints as missing, never as a match", () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-candidates-"));
  try {
    const file = join(dir, "homes.json");
    const a = { id: "a", ring: rect(0, 12, 8), eave_m: 6, peak_m: 9, floors: 2, year: 1925 };
    const b = { id: "b", ring: rect(30, 12, 8), year: 1925 };
    writeFileSync(file, JSON.stringify([a, b]));
    const r = runPlanCandidates([file]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("a and b: only alike");
    expect(r.out).toContain("eave 6 / ? m");
    expect(r.out).toContain("on the record: number of floors is not on the record for both");
    for (const bad of [
      "{}",
      "not json",
      '[{"id":"x","ring":[[0,0],[1,"a"],[2,2]]}]',
      '[{"ring":[]}]',
      '[{"id":"x","ring":[[0,0],[1,0],[1,1]],"year":"1900"}]',
    ]) {
      writeFileSync(file, bad);
      expect(runPlanCandidates([file]).code).toBe(1);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the command prints and writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-candidates-"));
  try {
    const file = join(dir, "homes.json");
    writeFileSync(file, JSON.stringify([home("a"), home("b", { ring: rect(30, 12, 8) })]));
    const r = runPlanCandidates([file]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("a and b: a match on the record");
    expect(JSON.parse(runPlanCandidates([file, "--json"]).out)[0].homes).toEqual(["a", "b"]);
    expect(readdirSync(dir)).toEqual(["homes.json"]);
    expect(runPlanCandidates([]).code).toBe(1);
    expect(runPlanCandidates([join(dir, "missing.json")]).code).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
