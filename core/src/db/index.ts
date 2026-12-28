// Connections, migrations and provisioning. One command (`opentown db provision`) creates a
// database if missing, enables PostGIS in it, and applies every migration whose content hash is new.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

export type Sql = postgres.Sql;

const MIGRATIONS = join(import.meta.dir, "../../drizzle");

export function connect(url: string, opts: postgres.Options<Record<string, never>> = {}): Sql {
  databaseName(url);
  return postgres(url, { max: 4, onnotice: () => {}, ...opts });
}

export function databaseName(url: string): string {
  const u = new URL(url);
  // The driver connects to a `dbname` (or `database`, `db`) query parameter over the path, so the
  // name every guard checks would not be the database it reaches. Refuse such URLs outright.
  for (const k of ["dbname", "database", "db"])
    if (u.searchParams.has(k))
      throw new Error(`database URL names its database with ?${k}=; put it in the path instead`);
  return decodeURIComponent(u.pathname.replace(/^\//, ""));
}

/** Destructive helpers call this first: only a database named `*_test` may be dropped or wiped. */
export function assertTestDatabase(url: string): void {
  const name = databaseName(url);
  if (!name.endsWith("_test"))
    throw new Error(`refusing a destructive operation on "${name}": not a _test database`);
}

export interface Migration {
  tag: string;
  sha256: string;
  statements: string[];
}

export function readMigrations(dir = MIGRATIONS): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      return {
        tag: f.replace(/\.sql$/, ""),
        sha256: createHash("sha256").update(text).digest("hex"),
        statements: text
          .split("--> statement-breakpoint")
          .map((s) => s.trim())
          .filter(Boolean),
      };
    });
}

/** Applies each migration whose content hash is absent from the journal, in file order. */
export async function migrate(sql: Sql, dir = MIGRATIONS): Promise<string[]> {
  await sql`CREATE EXTENSION IF NOT EXISTS postgis`;
  await sql`CREATE TABLE IF NOT EXISTS opentown_migrations (
    sha256 text PRIMARY KEY, tag text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
  const done = new Set(
    (await sql<{ sha256: string }[]>`SELECT sha256 FROM opentown_migrations`).map((r) => r.sha256),
  );
  const applied: string[] = [];
  for (const m of readMigrations(dir)) {
    if (done.has(m.sha256)) continue;
    await sql.begin(async (tx) => {
      for (const s of m.statements) await tx.unsafe(s);
      await tx`INSERT INTO opentown_migrations (sha256, tag) VALUES (${m.sha256}, ${m.tag})`;
    });
    applied.push(m.tag);
  }
  return applied;
}

/** Creates the database named in `url` if it does not exist, through a maintenance connection. */
export async function ensureDatabase(url: string): Promise<boolean> {
  const name = databaseName(url);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = connect(admin.toString(), { max: 1 });
  try {
    const [row] = await sql`SELECT 1 AS ok FROM pg_database WHERE datname = ${name}`;
    if (row) return false;
    await sql.unsafe(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
    return true;
  } finally {
    await sql.end();
  }
}

export async function provision(url: string): Promise<{ created: boolean; applied: string[] }> {
  const created = await ensureDatabase(url);
  const sql = connect(url, { max: 1 });
  try {
    return { created, applied: await migrate(sql) };
  } finally {
    await sql.end();
  }
}

/** Drops a `_test` database. Refuses any other name. */
export async function dropTestDatabase(url: string): Promise<void> {
  assertTestDatabase(url);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = connect(admin.toString(), { max: 1 });
  try {
    await sql.unsafe(`DROP DATABASE IF EXISTS "${databaseName(url)}" WITH (FORCE)`);
  } finally {
    await sql.end();
  }
}
