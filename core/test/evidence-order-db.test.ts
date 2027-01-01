// The SQL ladder and the code ladder agree for every method, and a value outside the vocabulary ranks weakest in both.
import { afterEach, expect, test } from "bun:test";
import { METHODS, methodStrength, strengthSql } from "@opentown/contracts";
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
