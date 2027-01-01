// A fresh, uniquely named `_test` database per caller, dropped afterwards. The base URL comes from
// OPENTOWN_TEST_DATABASE_URL; only its server and credentials are used.
import { setDefaultTimeout } from "bun:test";
import { connect, dropTestDatabase, provision, type Sql } from "../../core/src/db";

/** Bun gives a test 5 s. One that fills a town's database needs more on a busy machine, so every file that asks for a database gets this. */
export const DB_TEST_MS = 60_000;
setDefaultTimeout(DB_TEST_MS);

export interface TestDb {
  url: string;
  sql: Sql;
  drop(): Promise<void>;
}

export function testDatabaseUrl(label: string): string {
  const base = process.env.OPENTOWN_TEST_DATABASE_URL;
  if (!base) throw new Error("set OPENTOWN_TEST_DATABASE_URL (any database on a disposable Postgres server)");
  const u = new URL(base);
  const rand = Math.random().toString(36).slice(2, 8);
  u.pathname = `/opentown_${label.replace(/[^a-z0-9]/g, "_")}_${rand}_test`;
  return u.toString();
}

export async function freshDatabase(label: string): Promise<TestDb> {
  const url = testDatabaseUrl(label);
  try {
    await provision(url);
  } catch (e) {
    // It may have been made before it failed. Why it failed matters more than a drop that fails too.
    await dropTestDatabase(url).catch(() => {});
    throw e;
  }
  const sql = connect(url);
  return {
    url,
    sql,
    async drop() {
      await sql.end();
      await dropTestDatabase(url);
    },
  };
}
