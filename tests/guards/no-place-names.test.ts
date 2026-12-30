// Nothing about a town lives in code. The static half: no town, street or legacy place name, no
// projection code, coordinate pair or survey-unit word in the code folders. The behavioural half is
// the Testville pipeline and golden render: an invented town elsewhere on Earth runs end to end.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CREDIT_PHRASES, LEGACY_ALLOWED, LEGACY_WORDS } from "../support/legacy-words";

const ROOT = join(import.meta.dir, "../..");
const CODE = ["contracts", "core", "engine", "features", "site", "scripts"];
/** The two places allowed to name source units: the units table and the engine's one adapter. */
const UNIT_FILES = new Set(["contracts/src/units.ts", "engine/src/adapters/frame.ts"]);
/** `oc` and `pascal` are other projects' code, carried as it is. */
const SKIP_DIRS = new Set(["node_modules", "oc", "pascal", "drizzle", "dist"]);

function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      // Tests may name the invented fixture town; that is the point of it.
      if (SKIP_DIRS.has(e.name) || e.name === "test" || /\.test\.[a-z]+$/.test(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs|tsx|html|css|json)$/.test(e.name) && e.name !== "package.json") out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** Every town name, slug and id, and every value an area selector or boundary filter names (in lists too). */
function packNames(): string[] {
  const roots = [
    join(ROOT, "packs"),
    join(ROOT, "tests/fixtures/packs"),
    join(ROOT, "tests/fixtures/extra-packs"),
  ];
  for (const extra of (process.env.OPENTOWN_PACK_DIRS ?? "").split(":").filter(Boolean)) roots.push(extra);
  const names = new Set<string>();
  const addWords = (v: unknown): void => {
    if (typeof v === "string" && v.length >= 4) names.add(v.toLowerCase());
    else if (Array.isArray(v)) for (const x of v) addWords(x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) addWords(x);
  };
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root)) {
      const f = join(root, d, "pack.json");
      if (!existsSync(f)) continue;
      const m = JSON.parse(readFileSync(f, "utf8"));
      if (m.town) for (const k of ["id", "slug", "name"]) addWords(m.town[k]);
      for (const a of m.areas ?? []) {
        addWords(a.title);
        for (const c of Object.values(a.select?.where ?? {})) addWords(c);
      }
      for (const v of Object.values(m.town?.boundary?.where ?? {})) addWords(v);
    }
  }
  return [...names];
}

const LEGACY = LEGACY_WORDS;

test("code folders name no town, street or legacy place", () => {
  const names = [...packNames(), ...LEGACY];
  expect(names).toContain("testville");
  const hits: string[] = [];
  for (const dir of CODE)
    for (const f of files(join(ROOT, dir))) {
      // Crediting the project this one forked from is not naming a place.
      let text = readFileSync(f, "utf8").toLowerCase();
      for (const c of CREDIT_PHRASES) text = text.replaceAll(c, "");
      for (const n of names) if (text.includes(n)) hits.push(`${relative(ROOT, f)}: ${n}`);
    }
  expect(hits).toEqual([]);
});

const FALLBACK_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".venv",
  ".opentown",
  ".worktrees",
  ".card-cache",
]);

/** Every file git tracks, or the files on disk when this is not a checkout. */
function trackedFiles(): string[] {
  const r = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT });
  if (r.exitCode === 0)
    return r.stdout
      .toString()
      .split("\0")
      .filter((f) => f && existsSync(join(ROOT, f)));
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(join(ROOT, d), { withFileTypes: true })) {
      if (FALLBACK_SKIP_DIRS.has(e.name)) continue;
      const p = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk("");
  return out;
}

test("no file in the repository names a place of the project this one forked from", () => {
  const hits: string[] = [];
  const all = trackedFiles();
  expect(all).toContain("LICENSE");
  for (const rel of all) {
    if (LEGACY_ALLOWED.has(rel)) continue;
    const bytes = readFileSync(join(ROOT, rel));
    if (bytes.subarray(0, 8000).includes(0)) continue; // a picture or other binary
    let text = bytes.toString("utf8").toLowerCase();
    for (const c of CREDIT_PHRASES) text = text.replaceAll(c, "");
    for (const n of LEGACY_WORDS)
      if (text.includes(n) || rel.toLowerCase().includes(n)) hits.push(`${rel}: ${n}`);
  }
  expect(hits).toEqual([]);
});

test("code folders hold no projection codes, coordinate pairs or survey-unit words", () => {
  const hits: string[] = [];
  const latLon = /-?\b\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b/;
  const statePlane = /\b\d{6,7}(\.\d+)?\s*,\s*\d{6,7}(\.\d+)?\b/;
  // EPSG codes other than WGS84 itself (4326), which every published file uses by definition.
  const srid = /\b(?:EPSG:)?(2249|26986|32760|3857|2193|27700)\b/;
  const units = /\b(feet|foot|ft|us_ft)\b/i;
  for (const dir of CODE)
    for (const f of files(join(ROOT, dir))) {
      const rel = relative(ROOT, f);
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (latLon.test(line) || statePlane.test(line)) hits.push(`${rel}:${i + 1} coordinates`);
        if (srid.test(line)) hits.push(`${rel}:${i + 1} projection code`);
        if (!UNIT_FILES.has(rel) && units.test(line)) hits.push(`${rel}:${i + 1} unit word`);
      });
    }
  expect(hits).toEqual([]);
});
