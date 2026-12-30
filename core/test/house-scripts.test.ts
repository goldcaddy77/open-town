// The scripts another tool calls to make and check one house from files.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readModelClaim } from "@opentown/contracts";

setDefaultTimeout(60_000);
const ROOT = join(import.meta.dir, "../..");
const load = (f: string) => JSON.parse(readFileSync(join(ROOT, "tests/fixtures/houses", f), "utf8"));
const run = (script: string, ...args: string[]) => {
  const r = Bun.spawnSync(["bun", join(ROOT, script), ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
};
const made = (description: unknown) => ({
  v: 1,
  description,
  at: [0, 0],
  front_bearing_deg: 180,
  approved: false,
});

test("check-made-pack refuses what publishing refuses, and a value said twice", () => {
  const base = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses/pack.json"), "utf8"));
  const entity = base.claims[0].entity;
  const rest = { ...base.claims[0] };
  const check = (claims: { key: string; value: unknown }[]) => {
    const dir = mkdtempSync(join(tmpdir(), "made-pack-"));
    try {
      const all = claims.map((c) => ({ ...rest, entity, ...c }));
      writeFileSync(join(dir, "pack.json"), JSON.stringify({ ...base, claims: all }));
      return run("core/scripts/check-made-pack.ts", dir);
    } finally {
      rmSync(dir, { recursive: true });
    }
  };
  const plan = { key: "house.plan", value: load("plan-cottage.json") };
  const said = { key: "house.description", value: made(load("desc-cottage.json")) };
  expect(check([plan, said])).toMatchObject({ code: 0, out: "1 house checked" });
  const away = load("plan-cottage.json");
  // All of it stands 45 m off: nothing of the yard is left at the origin.
  Object.assign(away, { yard: {}, walks: [], garages: [] });
  for (const b of away.blocks) b.x += 45;
  const far = check([{ key: "house.plan", value: away }, said]);
  expect(far.code).not.toBe(0);
  expect(far.err).toContain("not a house standing at its own origin");
  const twice = check([plan, { ...plan, value: { ...plan.value, walks: [] } }, said]);
  expect(twice.code).not.toBe(0);
  expect(twice.err).toContain("says house.plan twice");
});

test("make-house takes its method either way it is written, and refuses an option it does not know", () => {
  const dir = mkdtempSync(join(tmpdir(), "make-house-"));
  try {
    const [plan, desc, out] = ["plan.json", "made.json", "out.json"].map((f) => join(dir, f)) as [
      string,
      string,
      string,
    ];
    writeFileSync(plan, JSON.stringify(load("plan-ell.json")));
    writeFileSync(desc, JSON.stringify(made(load("desc-ell.json"))));
    for (const [args, method] of [
      [[], "observed_photo"],
      [["--method", "estimated"], "estimated"],
      [["--method=estimated"], "estimated"],
    ] as const) {
      expect(run("engine/scripts/make-house.ts", plan, desc, out, ...args).code).toBe(0);
      expect(readModelClaim(JSON.parse(readFileSync(out, "utf8"))).finishes.wall!.method).toBe(method);
    }
    expect(run("engine/scripts/make-house.ts", plan, desc, out, "--mehtod", "estimated").err).toContain(
      "no option --mehtod",
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("house-shot refuses two shots of one name before it draws", async () => {
  const { shootHouse } = await import("../../engine/scripts/house-shot");
  const { compileModel } = await import("../../engine/src/compiler/model");
  const model = compileModel(load("plan-ell.json"), load("desc-ell.json"), {
    at: [0, 0],
    front_bearing_deg: 180,
    method: "derived",
  });
  const shot = { name: "front", eye: [0, 2, 15], look: [0, 2, 0] };
  await expect(shootHouse(model, [shot, shot])).rejects.toThrow(/two shots are called front/);
});
