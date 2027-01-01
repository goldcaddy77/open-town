import { expect, test } from "bun:test";
import { mergeParts, type PartsClaimIn } from "../src/compose/merge";

let n = 0;
const claim = (over: Partial<PartsClaimIn> & Pick<PartsClaimIn, "value">): PartsClaimIn => ({
  id: `c${++n}`,
  method: "seen",
  confidence: "high",
  precedence: 100,
  as_of: null,
  source_key: null,
  origin: "own",
  ...over,
});
const win = { kind: "window", side: "front", u: 1, v: 1, w: 1, h: 1.2, type: "double_hung" };

test("confirmed beats guessed, even from a stronger pack", () => {
  const r = mergeParts([
    claim({ method: "estimated", precedence: 900, value: { "front.w1": { ...win, type: "casement" } } }),
    claim({ method: "observed_photo", value: { "front.w1": win } }),
  ]);
  expect((r.parts[0]!.part as { type: string }).type).toBe("double_hung");
  expect(r.parts[0]!.p[0]).toBe("observed_photo");
});

test("plan confirmed beats own recorded", () => {
  const r = mergeParts([
    claim({ method: "recorded", value: { k: { ...win, type: "own" } } }),
    claim({ method: "seen", origin: "plan", value: { k: { ...win, type: "plan" } } }),
  ]);
  expect((r.parts[0]!.part as { type: string }).type).toBe("plan");
  expect(r.parts[0]!.p[3]).toBe("plan");
});

test("a plan capped by a weak reference ranks as a guess", () => {
  const r = mergeParts([
    claim({ method: "seen", origin: "plan", cap: 2, value: { k: { ...win, type: "plan" } } }),
    claim({ method: "estimated", value: { k: { ...win, type: "own" } } }),
  ]);
  expect((r.parts[0]!.part as { type: string }).type).toBe("own");
});

test("a patch changes one field and keeps the rest", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", shutters: true } } }),
    claim({ method: "estimated", origin: "plan", value: { k: win } }),
  ]);
  const part = r.parts[0]!.part as { shutters: boolean; type: string; u: number };
  expect(part.shutters).toBe(true);
  expect(part.type).toBe("double_hung");
  expect(part.u).toBe(1);
  expect(r.parts[0]!.p[0]).toBe("seen");
});

test("placement provenance shows a weaker method for position", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", type: "slider" } } }),
    claim({ method: "estimated", value: { k: win } }),
  ]);
  expect(r.parts[0]!.p[4]).toBe("estimated");
});

test("a null removes the part, and a weaker null does not", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { gone: null, kept: win } }),
    claim({ method: "estimated", value: { gone: win, kept: null } }),
  ]);
  expect(r.removed).toEqual(["gone"]);
  expect(r.parts.map((p) => p.key)).toEqual(["kept"]);
});

test("two equal claims that disagree are reported", () => {
  const r = mergeParts([
    claim({ value: { k: { ...win, type: "a" } } }),
    claim({ value: { k: { ...win, type: "b" } } }),
  ]);
  expect(r.issues.map((i) => i.code)).toEqual(["conflict"]);
  expect(r.parts[0]!.p[1]).toBe("disputed");
});

test("equal claims that agree are not a conflict", () => {
  const r = mergeParts([claim({ value: { k: win } }), claim({ value: { k: win } })]);
  expect(r.issues).toEqual([]);
});

test("a merged part that fails the schema is dropped and listed", () => {
  const r = mergeParts([claim({ value: { k: { kind: "window", type: "x" } } })]);
  expect(r.parts).toEqual([]);
  expect(r.issues[0]!.code).toBe("invalid_part");
  expect(r.issues[0]!.key).toBe("k");
});

test("agrees entries are recorded, not merged", () => {
  const r = mergeParts([
    claim({ value: { k: { agrees: "h1" } } }),
    claim({ origin: "plan", value: { k: win } }),
  ]);
  expect(r.checked).toEqual({ k: ["h1"] });
  expect(r.parts).toHaveLength(1);
});

test("the result is the same for any input order", () => {
  const cs = [
    claim({ value: { k: { ...win, type: "a" }, m: win } }),
    claim({ value: { k: { ...win, type: "b" } } }),
    claim({ method: "estimated", origin: "plan", value: { k: win, m: null } }),
    claim({ method: "recorded", as_of: "2020-01-01", value: { k: { kind: "window", shutters: true } } }),
    claim({ method: "recorded", as_of: "2021-01-01", value: { k: { kind: "window", shutters: false } } }),
  ];
  const want = JSON.stringify(mergeParts(cs));
  const perms = (a: PartsClaimIn[]): PartsClaimIn[][] =>
    a.length < 2
      ? [a]
      : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r]));
  for (const p of perms(cs)) expect(JSON.stringify(mergeParts(p))).toBe(want);
});

test("a winning capped plan claim shows its capped method", () => {
  const r = mergeParts([claim({ method: "observed_photo", origin: "plan", cap: 2, value: { k: win } })]);
  expect(r.parts[0]!.p[0]).toBe("estimated");
  const r1 = mergeParts([claim({ method: "seen", origin: "plan", cap: 1, value: { k: win } })]);
  expect(r1.parts[0]!.p[0]).toBe("recorded");
});

test("capped plan placement shows under an own patch", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", shutters: true } } }),
    claim({ method: "seen", origin: "plan", cap: 2, value: { k: win } }),
  ]);
  expect(r.parts[0]!.p[0]).toBe("seen");
  expect(r.parts[0]!.p[4]).toBe("estimated");
});

test("a partial placement patch does not hide estimated coordinates", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", w: 1, h: 1.2 } } }),
    claim({ method: "estimated", value: { k: { kind: "window", u: 2, v: 1 } } }),
    claim({ method: "estimated", precedence: 1, value: { k: win } }),
  ]);
  expect(r.parts[0]!.p[4]).toBe("estimated");
});

test("placement stronger than existence is not reported", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", shutters: true } } }),
    claim({ method: "measured", origin: "plan", value: { k: win } }),
  ]);
  expect(r.parts[0]!.p[4]).toBeUndefined();
});

test("equal claims disagreeing below a stronger patch are reported", () => {
  const r = mergeParts([
    claim({ method: "seen", value: { k: { kind: "window", shutters: true } } }),
    claim({ method: "recorded", value: { k: { ...win, type: "casement" } } }),
    claim({ method: "recorded", value: { k: { ...win, type: "double_hung" } } }),
  ]);
  expect(r.issues.some((i) => i.code === "conflict" && i.message.includes("type"))).toBe(true);
  expect(r.parts[0]!.p[1]).toBe("disputed");
});

test("checked keys do not depend on input order", () => {
  const a = claim({ value: { "b/w1": { agrees: "h2" } } });
  const b = claim({ value: { "a/w1": { agrees: "h1" } } });
  expect(JSON.stringify(mergeParts([a, b]))).toBe(JSON.stringify(mergeParts([b, a])));
});

test("malformed entries are rejected, not thrown on", () => {
  const r = mergeParts([
    claim({ value: { a: undefined, b: "xyz", c: [1], d: { agrees: "" }, e: { agrees: "h", extra: 1 } } }),
  ]);
  expect(r.parts).toEqual([]);
  expect(r.checked).toEqual({});
  expect(r.issues.length).toBe(5);
});

test("malformed entries across claims give the same result for any input order", () => {
  const c1 = claim({ value: { "b/w1": "bad" } });
  const c2 = claim({ value: { "a/w1": [1] } });
  const fwd = mergeParts([c1, c2]);
  expect(fwd.issues.map((i) => i.key)).toEqual(["a/w1", "b/w1"]);
  expect(JSON.stringify(mergeParts([c2, c1]))).toBe(JSON.stringify(fwd));
});

test("the estimator ranks below a plan guess and maps to own", () => {
  const r = mergeParts([
    claim({ method: "derived", origin: "estimator", value: { k: { ...win, type: "est" } } }),
    claim({ method: "estimated", origin: "plan", value: { k: { ...win, type: "plan" } } }),
  ]);
  expect((r.parts[0]!.part as { type: string }).type).toBe("plan");
  const only = mergeParts([claim({ method: "derived", origin: "estimator", value: { k: win } })]);
  expect(only.parts[0]!.p[3]).toBe("own");
});

test("a photo and a sighting are equals: placement from one is not tagged weaker than existence from the other", () => {
  const r = mergeParts([
    claim({
      method: "observed_photo",
      as_of: "2025-05-01",
      value: { "front.w1": { kind: "window", side: "front", type: "double_hung" } },
    }),
    claim({ method: "seen", as_of: "2025-04-01", value: { "front.w1": { u: 1, v: 1, w: 1, h: 1.2 } } }),
  ]);
  expect(r.parts[0]!.p).toHaveLength(4);
});
