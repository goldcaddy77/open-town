// The SQL ladder and the code ladder agree for every method, and a value outside the vocabulary ranks weakest in both.
import { afterEach, expect, test } from "bun:test";
import { compareEvidence, evidenceOrderSql, METHODS, methodStrength, strengthSql } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";

const dbs: TestDb[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
});

test("strengthSql gives the database the same strength as methodStrength", async () => {
  const d = await freshDatabase("evidence-order");
  dbs.push(d);
  const words = [...METHODS, "nonsense"];
  const rows = await d.sql.unsafe(`SELECT m, ${strengthSql("m")} AS s FROM unnest($1::text[]) AS t(m)`, [
    words,
  ] as never);
  expect(Object.fromEntries(rows.map((r) => [r.m, Number(r.s)]))).toEqual(
    Object.fromEntries(words.map((w) => [w, methodStrength(w)])),
  );
});

test("evidenceOrderSql sorts mixed facts exactly as compareEvidence does", async () => {
  const d = await freshDatabase("evidence-order-full");
  dbs.push(d);
  // every adjacent pair: a photo and a sighting; dated and undated; a newer low rank against an older high rank
  const facts = [
    { id: "a", m: "surveyed", d: "2001-01-01", p: 1 },
    { id: "b", m: "measured", d: "2024-01-01", p: 1 },
    { id: "c", m: "observed_photo", d: "2020-01-01", p: 50 },
    { id: "d", m: "seen", d: "2020-01-01", p: 5 },
    { id: "e", m: "seen", d: "2021-06-01", p: 1 },
    { id: "f", m: "recorded", d: "2025-01-01", p: 1 },
    { id: "g", m: "recorded", d: "2010-01-01", p: 99 },
    { id: "h", m: "recorded", d: null, p: 99 },
    { id: "i", m: "recorded", d: null, p: 100 },
    { id: "j", m: "recorded", d: "2025-01-01", p: 2 },
    { id: "k", m: "estimated", d: "2026-01-01", p: 99 },
    { id: "l", m: "nonsense", d: "2026-01-01", p: 99 },
  ];
  const order = evidenceOrderSql({ method: "m", asOf: "d", precedence: "p" });
  const rows = await d.sql.unsafe(
    `SELECT id FROM unnest($1::text[], $2::text[], $3::date[], $4::int[]) AS t(id, m, d, p) ORDER BY ${order}, id`,
    [facts.map((f) => f.id), facts.map((f) => f.m), facts.map((f) => f.d), facts.map((f) => f.p)] as never,
  );
  const want = [...facts]
    .sort((x, y) =>
      compareEvidence(
        { id: x.id, method: x.m, as_of: x.d, precedence: x.p, valueKey: "" },
        { id: y.id, method: y.m, as_of: y.d, precedence: y.p, valueKey: "" },
      ),
    )
    .map((f) => f.id);
  expect(rows.map((r) => r.id)).toEqual(want);
});
