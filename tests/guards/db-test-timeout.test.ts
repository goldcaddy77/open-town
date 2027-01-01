import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DB_TEST_MS } from "../support/db";

// A file that imports tests/support/db.ts must get DB_TEST_MS a test. Bun offers no way to read the
// default, so each probe file runs under `bun test --timeout 50` and sleeps 300 ms: it passes only
// when the import raised the limit. The two controls show the probe can fail.
const DB = join(import.meta.dir, "../support/db.ts");
const sleep = "await new Promise((r) => setTimeout(r, 300));";

async function runProbe(importsDb: boolean, ownLimitMs?: number): Promise<{ code: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "db-timeout-"));
  try {
    const file = join(dir, "probe.test.ts");
    const imp = importsDb ? `import ${JSON.stringify(DB)};\n` : "";
    const own = ownLimitMs === undefined ? "" : `, ${ownLimitMs}`;
    writeFileSync(
      file,
      `import { test } from "bun:test";\n${imp}test("probe", async () => { ${sleep} }${own});\n`,
    );
    const p = Bun.spawn([process.execPath, "test", "--timeout", "50", file], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out: out + err };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a file that imports tests/support/db.ts gets the longer database-test limit", async () => {
  const [withDb, withoutDb, ownLimit] = await Promise.all([
    runProbe(true),
    runProbe(false),
    runProbe(true, 20),
  ]);
  expect(DB_TEST_MS).toBe(60_000);
  expect(withDb.code, withDb.out).toBe(0);
  // controls: the bare 50 ms limit, and a test's own 20 ms limit, each fail by timing out
  expect(withoutDb.code).not.toBe(0);
  expect(withoutDb.out).toMatch(/timed out/i);
  expect(ownLimit.code).not.toBe(0);
  expect(ownLimit.out).toMatch(/timed out/i);
});
