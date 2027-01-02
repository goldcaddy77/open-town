# Test cost budget

A test that costs too much fails in Open Town's own test run, in the run that adds it. It adds no CI job and no browser run: `bunfig.toml` loads `tests/support/test-cost.ts` before every test file, and the tests already being run are counted.

- **What is counted**, for each test (its `beforeAll` is the file's one-time setup and is free):
  - subprocesses: every `Bun.spawn`, `Bun.spawnSync` and `node:child_process` start;
  - waiting: every delay of `setTimeout`, `Bun.sleep`, `Bun.sleepSync` and (in a browser test) `page.waitForTimeout` that ran out inside the test.
- **The budget** is in `tests/support/test-cost-rules.ts`: 2 subprocesses and 500 ms of waiting a test. The counts are what the test asked for, never how long the machine took, so a busy machine gives the same numbers.
- **When a test goes over**, it fails with its cost and the budget. Fake the timer or pass the wait in, start the process once in `beforeAll`, or drop the test when another one catches the same break.
- **Old offenders** are in `tests/test-cost-offenders.json`: one line a file, holding the most any one of its tests may cost. The lines of the browser files hold twice the most one run measured, because a loop that polls waits longer on a slow machine; the lines for subprocesses and fixed waits are exact. A test over its file's line fails, and a file whose worst test is back within the budget fails until its line goes. `tests/guards/test-cost.test.ts` holds the number of lines to `MOST_LISTED_FILES`, which only goes down. A run of chosen tests (`-t`) skips the stale-line check, because it sees only part of a file.
- **Not counted:** waiting done inside the page (`page.evaluate` with its own timer), processes a test starts through a library that holds its own copy of the spawn function, and concurrent tests (`test.concurrent`), whose counts would mix.

- **Cost of the check:** it adds no job and starts nothing of its own; one guard test (`tests/guards/test-cost.test.ts`, about 3 s, most of it the waits its probe must really make) proves every way a cost arrives is counted.
