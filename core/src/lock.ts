// One publisher at a time per town. The lock covers a town's whole run (load, resolve and publish), which is
// far longer than a transaction should be open, so it is held on a connection of its own for the run, not in
// a transaction. A second run for the same town waits here until the first ends. If a run dies the database
// drops its connection and with it the lock.
import type { Sql } from "./db";

/** Runs `fn` while holding the lock of each named town. Locks are taken in sorted order, so two runs cannot wait on each other. */
export async function withTownLocks<T>(sql: Sql, towns: string[], fn: () => Promise<T>): Promise<T> {
  const names = [...new Set(towns)].sort();
  const held = await sql.reserve();
  try {
    for (const n of names) await held`SELECT pg_advisory_lock(hashtext(${`opentown_publish:${n}`}))`;
    return await fn();
  } finally {
    // Unlocks every lock of this connection in one call, then hands the connection back.
    try {
      await held`SELECT pg_advisory_unlock_all()`;
    } finally {
      held.release();
    }
  }
}
