// A browser test whose town could not be built leaves no database and no folder behind.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../../core/src/db";
import { startTown } from "./site";

test("a town that cannot be built is cleaned up", async () => {
  const own = mkdtempSync(join(tmpdir(), "opentown-start-"));
  const before = process.env.TMPDIR;
  // Its own name: another run on the same server may be making a database right now.
  const label = `failed_start_${Math.random().toString(36).slice(2, 10)}`;
  const sql = connect(process.env.OPENTOWN_TEST_DATABASE_URL!.replace(/\/[^/]*$/, "/postgres"));
  try {
    process.env.TMPDIR = own;
    await expect(startTown(label, [join(own, "no-such-pack")])).rejects.toThrow();
    expect(readdirSync(own)).toEqual([]);
    expect(
      await sql`select datname from pg_database where datname like ${`opentown_${label}_%`}`,
    ).toHaveLength(0);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    await sql.end();
    rmSync(own, { recursive: true, force: true });
  }
}, 60_000);
