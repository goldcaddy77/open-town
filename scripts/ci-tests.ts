// Runs the tests of one GitHub job (tests/ci-parts.ts).
//   bun scripts/ci-tests.ts quick | browser PART | pictures PART
import { join } from "node:path";
import { jobArgs } from "../tests/ci-parts";

const [job = "", part] = process.argv.slice(2);
const run = Bun.spawn([process.execPath, "test", ...jobArgs(job, part ? Number(part) : undefined)], {
  cwd: join(import.meta.dir, ".."),
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await run.exited);
