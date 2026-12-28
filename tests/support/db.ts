// A fresh, uniquely named `_test` database per caller, dropped afterwards. The base URL comes from
// OPENTOWN_TEST_DATABASE_URL; only its server and credentials are used.
import { connect, dropTestDatabase, provision, type Sql } from "../../core/src/db";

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
  await provision(url);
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
