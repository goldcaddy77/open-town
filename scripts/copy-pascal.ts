// Copies the part code this repo borrows from Pascal (https://github.com/pascalorg/editor, MIT) into
// engine/pascal/, from one pinned commit. It starts at the names in ENTRY and follows every reference,
// declaration by declaration, so only code those names reach is copied. Each kept declaration is
// Pascal's own text. Imports are the one thing rewritten: they point at the file that defines the name.
//
//   bun scripts/copy-pascal.ts                     the commit recorded in engine/pascal/PINNED.json
//   bun scripts/copy-pascal.ts <full commit sha>   another commit; PINNED.json then records it
//   PASCAL_SRC=<dir> bun scripts/copy-pascal.ts    read a checkout already on disk (it must be at the commit)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseSync } from "oxc-parser";

const REPO = "https://github.com/pascalorg/editor";
const OUT = join(import.meta.dir, "../engine/pascal");
const PINNED = join(OUT, "PINNED.json");

/** What open-town uses: file under packages/, then the names. */
const ENTRY: Record<string, string[]> = {
  "nodes/src/geometry.ts": ["createBuiltinGeometryBuilder"],
  "core/src/schema/types.ts": ["AnyNode"],
  // The schemas a node is written with, one a kind.
  "core/src/schema/nodes/beam.ts": ["BeamNode"],
  "core/src/schema/nodes/block.ts": ["BlockNode"],
  "core/src/schema/nodes/building.ts": ["BuildingNode"],
  "core/src/schema/nodes/ceiling.ts": ["CeilingNode"],
  "core/src/schema/nodes/chimney.ts": ["ChimneyNode"],
  "core/src/schema/nodes/column.ts": ["ColumnNode"],
  "core/src/schema/nodes/cupola.ts": ["CupolaNode"],
  "core/src/schema/nodes/door.ts": ["DoorNode"],
  "core/src/schema/nodes/dormer.ts": ["DormerNode"],
  "core/src/schema/nodes/downspout.ts": ["DownspoutNode"],
  "core/src/schema/nodes/fence.ts": ["FenceNode"],
  "core/src/schema/nodes/fence-feature.ts": ["FenceGateNode", "FenceOpeningNode"],
  "core/src/schema/nodes/gutter.ts": ["GutterNode"],
  "core/src/schema/nodes/hedge.ts": ["HedgeNode"],
  "core/src/schema/nodes/level.ts": ["LevelNode"],
  "core/src/schema/nodes/rock.ts": ["RockNode"],
  "core/src/schema/nodes/roof.ts": ["RoofNode"],
  "core/src/schema/nodes/roof-segment.ts": ["RoofSegmentNode"],
  "core/src/schema/nodes/site.ts": ["SiteNode"],
  "core/src/schema/nodes/skylight.ts": ["SkylightNode"],
  "core/src/schema/nodes/slab.ts": ["SlabNode"],
  "core/src/schema/nodes/solar-panel.ts": ["SolarPanelNode"],
  "core/src/schema/nodes/stair.ts": ["StairNode"],
  "core/src/schema/nodes/stair-segment.ts": ["StairSegmentNode"],
  "core/src/schema/nodes/tree.ts": ["TreeNode"],
  "core/src/schema/nodes/wall.ts": ["WallNode"],
  "core/src/schema/nodes/window.ts": ["WindowNode"],
  "core/src/schema/nodes/zone.ts": ["ZoneNode"],
  "core/src/procedural-items/world-pose.ts": ["worldPoses"],
  "nodes/src/tree/plain-geometry.ts": ["buildPlainTreeGeometry", "resolveTreeGeometryDependenciesForNodes"],
  "nodes/src/hedge/plain-geometry.ts": [
    "buildPlainHedgeGeometry",
    "resolveHedgeGeometryDependenciesForNodes",
  ],
};
/** Names not copied, by file ("*" is the whole file). engine/pascal/stand-ins.ts supplies them by hand. */
const STAND_INS: { file: RegExp; names: "*" | string[] }[] = [
  // The editor's live state (React and zustand): in a build nothing is being dragged, so it is empty.
  { file: /^core\/src\/store\//, names: "*" },
  { file: /^viewer\/src\/lib\/node-top-surface-height\.ts$/, names: "*" },
  // The types of the editor's plug-in registry, which mention React components.
  { file: /^core\/src\/registry\/types\.ts$/, names: "*" },
  // Pascal's texture library. Its pictures are outside the MIT licence.
  { file: /^core\/src\/material-library\.ts$/, names: ["MATERIAL_CATALOG"] },
  // Kinds no house front needs: indoor fittings, pipes and ducts, ground cover, attached sheds, roof vents, scripted elements.
  {
    file: /^nodes\/src\/(box-vent|cabinet|duct-[a-z]+|element(?!\/(?:profile|planar)\.)|elevator|eyebrow-vent|hvac-equipment|imported-mesh|lawn|lean-to-extension|lineset|liquid-line|pipe-[a-z]+|planting|procedural-item|ridge-vent|shelf|turbine-vent)\//,
    names: "*",
  },
];
const stoodIn = (file: string, name: string) =>
  STAND_INS.some((s) => s.file.test(file) && (s.names === "*" || s.names.includes(name)));
/** Never copied, whatever reaches them: the pinned code must stay plain functions. */
const BANNED = /^(react|react-dom|zustand|@react-three|idb-keyval|@radix-ui|lucide-react)(\/|$)/;

// biome-ignore lint/suspicious/noExplicitAny: the parser's syntax tree, walked generically
type Node = any;
interface Statement {
  start: number;
  end: number;
  names: string[];
  refs: Set<string>;
  isType: boolean;
}
interface Import {
  spec: string;
  name: string;
}
interface Module {
  path: string;
  text: string;
  statements: Statement[];
  effects: Statement[];
  imports: Map<string, Import>;
  /** Exported name to a local name, or to a name in another module. */
  exports: Map<string, { local: string } | Import>;
  stars: string[];
}
type Target =
  | { file: string; name: string }
  | { external: string; name: string }
  | { standIn: true; name: string };

const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};

const commit = process.argv[2] ?? (JSON.parse(readFileSync(PINNED, "utf8")).commit as string);
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("give the full 40-character commit sha");
let checkout = process.env.PASCAL_SRC;
const scratch = checkout ? undefined : mkdtempSync(join(tmpdir(), "pascal-"));
if (scratch) {
  process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
  checkout = scratch;
  git(scratch, "init", "-q");
  git(scratch, "fetch", "-q", "--depth", "1", REPO, commit);
  git(scratch, "checkout", "-q", "FETCH_HEAD");
}
const source = checkout!;
if (git(source, "rev-parse", "HEAD") !== commit) throw new Error(`${source} is not at ${commit}`);
if (git(source, "status", "--porcelain", "packages")) throw new Error(`${source} has changes of its own`);
const packages = join(source, "packages");

function patternNames(p: Node, out: string[] = []): string[] {
  if (!p) return out;
  if (p.type === "Identifier") out.push(p.name);
  else if (p.type === "ObjectPattern")
    for (const q of p.properties) patternNames(q.type === "RestElement" ? q.argument : q.value, out);
  else if (p.type === "ArrayPattern") for (const q of p.elements) patternNames(q, out);
  else if (p.type === "AssignmentPattern") patternNames(p.left, out);
  else if (p.type === "RestElement") patternNames(p.argument, out);
  return out;
}

/** Every identifier a statement mentions, leaving out property names. A shadowed name only copies too much. */
function references(node: Node, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const n of node) references(n, out);
    return out;
  }
  if (node.type === "Identifier" || node.type === "JSXIdentifier") out.add(node.name);
  for (const [k, v] of Object.entries(node)) {
    if (!v || typeof v !== "object") continue;
    const fixedName =
      (k === "property" && node.type === "MemberExpression" && !node.computed) ||
      (k === "right" && node.type === "TSQualifiedName") ||
      (k === "key" && "computed" in node && !node.computed && !node.shorthand);
    if (!fixedName) references(v, out);
  }
  return out;
}

const modules = new Map<string, Module>();
function load(path: string): Module {
  const known = modules.get(path);
  if (known) return known;
  const text = readFileSync(join(packages, path), "utf8");
  const parsed = parseSync(path, text, { range: true });
  if (parsed.errors.length) throw new Error(`${path}: ${parsed.errors[0]!.message}`);
  // The parser counts UTF-16 units, as strings here do.
  const mod: Module = {
    path,
    text,
    statements: [],
    effects: [],
    imports: new Map(),
    exports: new Map(),
    stars: [],
  };
  modules.set(path, mod);
  const nameOf = (n: Node) => (n.type === "Literal" ? n.value : n.name) as string;
  for (const s of parsed.program.body as Node[]) {
    if (s.type === "ImportDeclaration") {
      if (!s.specifiers.length)
        mod.effects.push({ start: s.start, end: s.end, names: [], refs: new Set(), isType: false });
      for (const i of s.specifiers) {
        const name =
          i.type === "ImportNamespaceSpecifier"
            ? "*"
            : i.type === "ImportDefaultSpecifier"
              ? "default"
              : nameOf(i.imported);
        mod.imports.set(i.local.name, { spec: s.source.value, name });
      }
      continue;
    }
    if (s.type === "ExportAllDeclaration") {
      if (s.exported) mod.exports.set(nameOf(s.exported), { spec: s.source.value, name: "*" });
      else mod.stars.push(s.source.value);
      continue;
    }
    if (s.type === "ExportNamedDeclaration" && !s.declaration) {
      for (const e of s.specifiers)
        mod.exports.set(
          nameOf(e.exported),
          s.source ? { spec: s.source.value, name: nameOf(e.local) } : { local: nameOf(e.local) },
        );
      continue;
    }
    if (s.type === "ExportDefaultDeclaration" && s.declaration.type === "Identifier") {
      mod.exports.set("default", { local: s.declaration.name });
      continue;
    }
    if (s.type === "ExportDefaultDeclaration") throw new Error(`${path}: default exports are not handled`);
    const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
    const names: string[] =
      d.type === "VariableDeclaration"
        ? d.declarations.flatMap((v: Node) => patternNames(v.id))
        : d.id?.type === "Identifier"
          ? [d.id.name]
          : [];
    const statement: Statement = {
      start: s.start,
      end: s.end,
      names,
      refs: references(d),
      isType: d.type === "TSInterfaceDeclaration" || d.type === "TSTypeAliasDeclaration",
    };
    if (names.length === 0) mod.effects.push(statement);
    else mod.statements.push(statement);
    if (s !== d) for (const n of names) mod.exports.set(n, { local: n });
  }
  return mod;
}

const packageExports = new Map<string, Record<string, { import: string }>>();
/** The source file a specifier names, or undefined for a package this repo installs. */
function locate(spec: string, from: string): string | undefined {
  let base: string;
  const own = /^@pascal-app\/(core|nodes|viewer|editor)(?:\/(.*))?$/.exec(spec);
  if (spec.startsWith(".")) base = join(dirname(from), spec);
  else if (own) {
    const pkg = own[1]!;
    if (!packageExports.has(pkg))
      packageExports.set(pkg, JSON.parse(readFileSync(join(packages, pkg, "package.json"), "utf8")).exports);
    const entry = packageExports.get(pkg)![own[2] ? `./${own[2]}` : "."];
    if (!entry) throw new Error(`${from}: ${spec} is not exported`);
    base = join(pkg, entry.import.replace("./dist/", "src/"));
  } else return undefined;
  base = base.replace(/\.js$/, "");
  for (const x of ["", ".ts", ".tsx", "/index.ts"])
    if (/\.(tsx?|json)$/.test(base + x) && existsSync(join(packages, base + x))) return base + x;
  throw new Error(`${from}: cannot find ${spec}`);
}

/** Follow re-exports to the file that declares a name. */
function resolveExport(file: string, name: string, seen = new Set<string>()): Target | undefined {
  if (name === "*") return { file, name };
  if (seen.has(file)) return undefined;
  seen.add(file);
  const mod = load(file);
  const e = mod.exports.get(name);
  if (e) {
    if ("local" in e) {
      const i = mod.imports.get(e.local);
      return i ? resolveImport(i, file) : { file, name: e.local };
    }
    return resolveImport(e, file);
  }
  for (const s of mod.stars) {
    const next = locate(s, file);
    const hit = next && resolveExport(next, name, seen);
    if (hit) return hit;
  }
  return undefined;
}
function resolveImport(i: Import, from: string): Target {
  const file = locate(i.spec, from);
  if (!file) return { external: i.spec, name: i.name };
  const hit = resolveExport(file, i.name);
  if (!hit) throw new Error(`${from}: ${i.name} is not exported by ${i.spec}`);
  return "file" in hit && stoodIn(hit.file, hit.name) ? { standIn: true, name: hit.name } : hit;
}

const kept = new Map<string, Set<Statement>>();
const usedImports = new Map<string, Map<string, Target>>();
const via = new Map<string, string>();
const queue: { file: string; name: string; by: string }[] = [];
function need(file: string, name: string, by: string) {
  queue.push({ file, name, by });
}
function trail(file: string): string {
  const out = [file];
  for (let f = via.get(file); f && !out.includes(f); f = via.get(f)) out.push(f);
  return out.join(" <- ");
}
function keep(mod: Module, s: Statement) {
  const set = kept.get(mod.path)!;
  if (set.has(s)) return;
  set.add(s);
  for (const r of s.refs) need(mod.path, r, mod.path);
}
for (const [file, names] of Object.entries(ENTRY)) for (const n of names) need(file, n, "ENTRY");
while (queue.length) {
  const { file, name, by } = queue.pop()!;
  const mod = load(file);
  if (!kept.has(file)) {
    kept.set(file, new Set());
    usedImports.set(file, new Map());
    if (by !== "ENTRY") via.set(file, by);
  }
  if (name === "*") {
    for (const s of mod.statements) keep(mod, s);
    if (mod.stars.length) throw new Error(`${trail(file)}: a namespace import of a barrel is not handled`);
    continue;
  }
  if (stoodIn(file, name)) {
    usedImports.get(file)!.set(name, { standIn: true, name });
    continue;
  }
  const imported = mod.imports.get(name);
  if (imported) {
    if (usedImports.get(file)!.has(name)) continue;
    const target = resolveImport(imported, file);
    if ("external" in target && BANNED.test(target.external))
      throw new Error(`${target.external} is reached: ${name} in ${trail(file)}`);
    usedImports.get(file)!.set(name, target);
    if ("file" in target) need(target.file, target.name, file);
    continue;
  }
  for (const s of mod.statements) if (s.names.includes(name)) keep(mod, s);
  // A bare top-level statement (`evaluator.useGroups = true`) comes along with the names it touches.
  const have = new Set([...kept.get(file)!].flatMap((s) => s.names));
  for (const e of mod.effects) if ([...e.refs].some((r) => have.has(r))) keep(mod, e);
}

const standInText = readFileSync(join(OUT, "stand-ins.ts"), "utf8");
const standInTypes = new Set([...standInText.matchAll(/^export type (\w+)/gm)].map((m) => m[1]!));
const standInValues = new Set(
  [...standInText.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]!),
);
const isTypeTarget = (t: Target) => {
  if ("standIn" in t) return standInTypes.has(t.name);
  if (!("file" in t) || t.name === "*") return false;
  const all = load(t.file).statements.filter((s) => s.names.includes(t.name));
  return all.length > 0 && all.every((s) => s.isType);
};
const outPath = (file: string) => file.replace("/src/", "/");
const externals = new Set<string>();
const written: string[] = [];
const standInNames = new Set<string>();
const outputs = new Map<string, string>();
for (const [file, set] of [...kept].sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (set.size === 0) continue;
  const mod = load(file);
  const bySource = new Map<string, string[]>();
  for (const [local, t] of usedImports.get(file)!) {
    let from: string;
    if ("external" in t) externals.add((from = t.external));
    else if ("standIn" in t) {
      standInNames.add(t.name);
      from = relative(dirname(outPath(file)), "stand-ins");
    } else {
      from = relative(dirname(outPath(file)), outPath(t.file)).replace(/\.tsx?$/, "");
      if (!from.startsWith(".")) from = `./${from}`;
    }
    const list = bySource.get(from) ?? [];
    list.push(
      t.name === "*"
        ? `* as ${local}`
        : `${isTypeTarget(t) ? "type " : ""}${t.name === local ? local : `${t.name} as ${local}`}`,
    );
    bySource.set(from, list);
  }
  const lines: string[] = [];
  for (const [from, list] of [...bySource].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const x of list.filter((y) => y.startsWith("* as "))) lines.push(`import ${x} from '${from}'`);
    const named = list.filter((y) => !y.startsWith("* as ")).sort();
    if (named.length) lines.push(`import { ${named.join(", ")} } from '${from}'`);
  }
  // A kept statement brings the comment above it: everything back to the end of the one before.
  const parsed = parseSync(file, mod.text);
  const ends = [...parsed.program.body].map((s: Node) => s.end as number);
  const body = [...set]
    .sort((a, b) => a.start - b.start)
    .map((s) => mod.text.slice(Math.max(0, ...ends.filter((e) => e <= s.start)), s.end).trim());
  // Names exported in a list, not where they are declared.
  const direct = new Set(
    [...set].filter((s) => mod.text.slice(s.start, s.end).startsWith("export")).flatMap((s) => s.names),
  );
  const listed = [...mod.exports].flatMap(([, e]) =>
    "local" in e && !direct.has(e.local) && [...set].some((s) => s.names.includes(e.local)) ? [e.local] : [],
  );
  if (listed.length) body.push(`export { ${[...new Set(listed)].sort().join(", ")} }`);
  // A notice stays with its code even when the lines it stood above were left behind.
  const notices = parsed.comments
    .filter((c) => /copyright|@license/i.test(c.value))
    .map((c) => mod.text.slice(c.start, c.end))
    .filter((c) => !body.some((b) => b.includes(c)));
  outputs.set(
    outPath(file),
    `${[`// @ts-nocheck\n// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.`, ...notices, lines.join("\n"), ...body].filter(Boolean).join("\n\n")}\n`,
  );
  written.push(file);
}

console.log(`${written.length} files, ${[...outputs.values()].join("").split("\n").length} lines`);
console.log("packages:", [...externals].sort().join(", "));
const missing = [...standInNames].filter((n) => !standInTypes.has(n) && !standInValues.has(n));
if (missing.length) throw new Error(`engine/pascal/stand-ins.ts lacks: ${missing.sort().join(", ")}`);
const unused = [...standInTypes, ...standInValues].filter((n) => !standInNames.has(n));
if (unused.length) throw new Error(`engine/pascal/stand-ins.ts has names nothing uses: ${unused.join(", ")}`);

for (const dir of ["core", "nodes", "viewer"]) rmSync(join(OUT, dir), { recursive: true, force: true });
for (const [path, text] of outputs) {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), text);
}
writeFileSync(join(OUT, "LICENSE"), readFileSync(join(source, "LICENSE")));
// Each package's own licence too: two of them credit authors the root one does not.
for (const dir of ["core", "nodes", "viewer"])
  writeFileSync(join(OUT, dir, "LICENSE"), readFileSync(join(packages, dir, "LICENSE")));
writeFileSync(PINNED, `${JSON.stringify({ repo: REPO, commit, entry: ENTRY }, null, 2)}\n`);
