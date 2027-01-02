// What the test cost budget allows. Kept apart from the patches in test-cost.ts so it is plain to test.

export interface Cost {
  subprocesses: number;
  waitMs: number;
}
/** The most one test of a file may cost, for a file already over the budget. */
export type Offenders = Record<string, Cost>;

/** Every test may start this many subprocesses, and wait this long on the real clock. */
export const BUDGET: Cost = { subprocesses: 2, waitMs: 500 };

/** What is wrong with one test's cost, or "" when it is fine. `allowed` is the file's line in the offenders list. */
export function decide(cost: Cost, allowed: Cost | undefined): string {
  const over = (limit: Cost) => cost.subprocesses > limit.subprocesses || cost.waitMs > limit.waitMs;
  const said = `${cost.subprocesses} subprocesses and ${cost.waitMs} ms of waiting`;
  if (!allowed) {
    if (!over(BUDGET)) return "";
    return `this test costs ${said}; the budget is ${BUDGET.subprocesses} and ${BUDGET.waitMs} ms (tests/support/test-cost-rules.ts). Fake the timer or pass the wait in, and start a process once in beforeAll.`;
  }
  if (over(allowed)) {
    return `this test costs ${said}, more than the ${allowed.subprocesses} and ${allowed.waitMs} ms this file is allowed in tests/test-cost-offenders.json. Cut it; the list never grows.`;
  }
  return "";
}

/** Whether a file's line in the offenders list is no longer needed: its worst test is within the budget. */
export function isStale(worst: Cost): boolean {
  return worst.subprocesses <= BUDGET.subprocesses && worst.waitMs <= BUDGET.waitMs;
}
