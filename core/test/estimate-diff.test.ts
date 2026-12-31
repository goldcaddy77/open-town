import { expect, test } from "bun:test";
import { diffEstimates, estimateId } from "../src/estimators/diff";

const row = (entity_id: string, key: string, value: unknown) => ({ entity_id, key, value, note: "n" });
const prev = (...rows: ReturnType<typeof row>[]) =>
  new Map(rows.map((r) => [estimateId(r.entity_id, r.key), { value: r.value }] as const));

test("equal values write nothing", () => {
  const rows = [
    row("a", "roof.form", "gable"),
    row("b", "stories", 2),
    row("b", "openings.front", { x: 1, y: [1, 2] }),
  ];
  const { write, unchanged } = diffEstimates(prev(...rows), rows);
  expect(write).toEqual([]);
  expect(unchanged).toBe(3);
});

test("one changed value writes one row", () => {
  const before = [row("a", "roof.form", "gable"), row("b", "stories", 2)];
  const after = [row("a", "roof.form", "gable"), row("b", "stories", 3)];
  const { write } = diffEstimates(prev(...before), after);
  expect(write).toEqual([row("b", "stories", 3)]);
});

test("object key order does not make a change", () => {
  const { write } = diffEstimates(prev(row("a", "k", { x: 1, y: 2 })), [row("a", "k", { y: 2, x: 1 })]);
  expect(write).toEqual([]);
});

test("a new value writes one row", () => {
  const { write } = diffEstimates(prev(row("a", "k", 1)), [row("a", "k", 1), row("a", "j", 2)]);
  expect(write).toEqual([row("a", "j", 2)]);
});

test("a value no longer estimated is withdrawn once", () => {
  const { write } = diffEstimates(prev(row("a", "k", 1), row("a", "j", 2)), [row("a", "k", 1)]);
  expect(write).toEqual([{ entity_id: "a", key: "j", value: null, withdrawn: true }]);
});

test("a changed method or confidence on an equal value writes one row", () => {
  const was = new Map([[estimateId("a", "k"), { value: 1, method: "estimated", confidence: "low" }]]);
  const next = { ...row("a", "k", 1), method: "derived", confidence: "medium" };
  expect(diffEstimates(was, [next]).write).toEqual([next]);
  expect(diffEstimates(was, [row("a", "k", 1)]).unchanged).toBe(1);
});

test("an estimate written before it named its inputs is written again, once", () => {
  const old = new Map([[estimateId("a", "k"), { value: 1, traced: false }]]);
  expect(diffEstimates(old, [row("a", "k", 1)]).write).toEqual([row("a", "k", 1)]);
  const now = new Map([[estimateId("a", "k"), { value: 1, traced: true }]]);
  expect(diffEstimates(now, [row("a", "k", 1)]).write).toEqual([]);
});
