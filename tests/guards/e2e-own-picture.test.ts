// A browser test takes its own picture. A variable that only a picture test sets is empty whenever the review
// leaves the picture tests out (`-t "^(?!picture: )"`), so a test reading it fails for no real reason.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";

const E2E = join(import.meta.dir, "../e2e");

// biome-ignore lint/suspicious/noExplicitAny: the parser's tree is walked by shape
type Node = any;
type Mode = "picture" | "test" | "other";

/** The names a binding pattern declares. */
function names(p: Node, out: string[] = []): string[] {
  if (!p) return out;
  if (p.type === "Identifier") out.push(p.name);
  else if (p.type === "ObjectPattern")
    for (const x of p.properties) names(x.type === "RestElement" ? x.argument : x.value, out);
  else if (p.type === "ArrayPattern") for (const x of p.elements) names(x, out);
  else if (p.type === "AssignmentPattern") names(p.left, out);
  else if (p.type === "RestElement") names(p.argument, out);
  return out;
}

/** What a function or block declares itself, so a same-named local is not taken for the module's variable. */
function declaredHere(node: Node): string[] {
  const out: string[] = [];
  const decls = (s: Node) => {
    if (s?.type === "VariableDeclaration") for (const d of s.declarations) names(d.id, out);
    else if ((s?.type === "FunctionDeclaration" || s?.type === "ClassDeclaration") && s.id)
      out.push(s.id.name);
  };
  if (/Function/.test(node.type)) for (const p of node.params) names(p, out);
  if (node.type === "CatchClause") names(node.param, out);
  if (node.type === "BlockStatement") for (const s of node.body) decls(s);
  if (/^For(In|Of)?Statement$/.test(node.type)) decls(node.init ?? node.left);
  return out;
}

/** Which kind of test call this is: `pictureTest(...)` is a picture; `test(...)`, `test.each(...)(...)` and the like are not. */
function callMode(call: Node): Mode | undefined {
  let c = call.callee;
  while (c.type === "CallExpression" || c.type === "MemberExpression")
    c = c.type === "CallExpression" ? c.callee : c.object;
  if (c.type !== "Identifier") return undefined;
  return c.name === "pictureTest" ? "picture" : c.name === "test" ? "test" : undefined;
}

/** `file: name` for each module-level `let` that only a picture test assigns and a non-picture test reads. */
export function pictureOnlyReads(file: string, src: string): string[] {
  const { program, errors } = parseSync(file, src);
  if (errors.length) throw new Error(`${file}: ${errors[0]!.message}`);
  const lets = new Set<string>();
  for (const s of program.body as Node[]) {
    const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
    if (d?.type === "VariableDeclaration" && d.kind === "let")
      for (const x of d.declarations) for (const n of names(x.id)) lets.add(n);
  }
  const inPicture = new Set<string>();
  const elsewhere = new Set<string>(); // assigned outside a picture test: a hook, a helper, a plain test
  const readInTest = new Set<string>();
  const walk = (n: Node, shadow: Set<string>, mode: Mode, skipKey?: string): void => {
    if (!n || typeof n.type !== "string") return;
    const own = declaredHere(n);
    if (own.length) shadow = new Set([...shadow, ...own]);
    if (n.type === "CallExpression") mode = callMode(n) ?? mode;
    const live = (name: string) => lets.has(name) && !shadow.has(name);
    if (n.type === "AssignmentExpression" || n.type === "UpdateExpression") {
      const t = n.type === "UpdateExpression" ? n.argument : n.left;
      if (t.type === "Identifier" && live(t.name)) (mode === "picture" ? inPicture : elsewhere).add(t.name);
    }
    if (n.type === "Identifier" && skipKey !== "name" && mode === "test" && live(n.name))
      readInTest.add(n.name);
    for (const [k, v] of Object.entries(n)) {
      if (k === "type" || typeof v !== "object" || v === null) continue;
      // A property name or member name is not a variable, unless written `[name]` / `obj[name]`.
      const plain =
        (n.type === "MemberExpression" && k === "property" && !n.computed) ||
        (n.type === "Property" && k === "key" && !n.computed);
      if (plain) continue;
      for (const c of Array.isArray(v) ? v : [v]) walk(c, shadow, mode);
    }
  };
  walk(program, new Set(), "other");
  return [...inPicture].filter((n) => !elsewhere.has(n) && readInTest.has(n)).map((n) => `${file}: ${n}`);
}

test("no browser test reads a variable that only a picture test sets", () => {
  const files = readdirSync(E2E).filter((f) => f.endsWith(".test.ts"));
  expect(files.length).toBeGreaterThan(5);
  expect(files.flatMap((f) => pictureOnlyReads(f, readFileSync(join(E2E, f), "utf8")))).toEqual([]);
});

const reads = 'test("reads", () => expect(shot).toBeDefined());';
const cases: [string, string, string[]][] = [
  [
    "the old shape",
    `let shot: PNG;\npictureTest("a.png", async () => {\n  shot = await render();\n  return shot;\n});\n${reads}`,
    ["shot"],
  ],
  [
    "a picture test in a for loop",
    `let shot: PNG;\nfor (const l of ["light"]) {\n  pictureTest("a.png", async () => {\n    shot = await render(l);\n    return shot;\n  });\n}\n${reads}`,
    ["shot"],
  ],
  [
    "a test in describe",
    `let shot: PNG;\npictureTest("a.png", async () => {\n  shot = await render();\n  return shot;\n});\ndescribe("d", () => {\n  ${reads}\n});`,
    ["shot"],
  ],
  [
    "a test in a for loop",
    `let shot: PNG;\npictureTest("a.png", async () => { shot = await render(); return shot; });\nfor (const x of [1]) {\n  ${reads}\n}`,
    ["shot"],
  ],
  [
    "an assignment as the arrow's value",
    `let walking: PNG | undefined;\npictureTest("a.png", async () => (walking = await render()));\ntest("reads", () => walking!);`,
    ["walking"],
  ],
  [
    "a ??= assignment",
    `let shot: PNG | undefined;\npictureTest("a.png", async () => (shot ??= await render()));\n${reads}`,
    ["shot"],
  ],
  [
    "test.each",
    `let shot: PNG;\npictureTest("a.png", async () => (shot = await render()));\ntest.each([1])("reads", () => shot);`,
    ["shot"],
  ],
  [
    "a variable also set in beforeAll",
    `let shot: PNG;\nbeforeAll(async () => {\n  shot = await render();\n});\npictureTest("a.png", async () => (shot = await render()));\n${reads}`,
    [],
  ],
  [
    "a local with the same name",
    `let out: string;\npictureTest("a.png", async () => {\n  let out = "x";\n  out = "y";\n  return out;\n});\ntest("reads", () => { const out = 1; return out; });`,
    [],
  ],
  [
    "the name only in a string or a property",
    `let shot: PNG;\npictureTest("a.png", async () => (shot = await render()));\ntest("shot", () => ({ shot: 1 }).shot); // shot`,
    [],
  ],
  [
    "a picture test that reads what a test set",
    `let shot: PNG;\ntest("sets", async () => { shot = await render(); });\npictureTest("a.png", async () => shot);`,
    [],
  ],
  [
    "a test with its own picture",
    `test("own", async () => {\n  const shot = await render();\n  expect(shot).toBeDefined();\n});`,
    [],
  ],
];
for (const [name, src, want] of cases)
  test(`the guard: ${name}`, () => {
    expect(pictureOnlyReads("x.test.ts", src)).toEqual(want.map((n) => `x.test.ts: ${n}`));
  });
