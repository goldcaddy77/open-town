# Walking smoothness

A freeze while walking (a frame of a quarter second) hides from the counts of triangles, draws and memory. Two
checks watch for it, and the speed page (`?perf=1`) shows the number a phone cannot report as a long task.

## Where each one runs

| Check | Runs | Fails when |
| --- | --- | --- |
| `engine/test/walk-work.test.ts`, a scripted walk of 200 m over the ground | in CI, on every change, with the other engine tests | one step of the walk does more than its work budget (counted in triangles, not milliseconds, so every machine agrees) |
| `scripts/walk-smoothness.ts`, a timed walk of the real town | on a schedule (daily, and after each deploy) on the machine that watches the live site | the longest frame is worse than the saved baseline |

The choice: **both**, each kept light. CI cannot time a frame fairly (the runners are uneven), so it counts work;
the scheduled walk times real frames on a fixed machine.

## The timed walk

```
bun scripts/walk-smoothness.ts <town url with an exact camera> --history walk-history.jsonl
bun scripts/walk-smoothness.ts <town url> --history walk-history.jsonl --set-baseline
```

The link's camera is the route: it is the same start and heading every run. The walk holds the forward key for 12
seconds, then reads the longest frame and what ran in it. Every run adds one line to the history file, so runs can be
compared over time; keep that file between runs. A run fails (exit 1) when the longest frame is over the baseline by
25% and by at least 30 ms, and says what ran in that frame. With no baseline it passes and says how to save one.
A baseline moves only by `--set-baseline` after a change that made the walk better, or one that was meant to cost more.

## The speed page

The row "longest frame while walking (ms)" shows the longest frame of the last walk (the last ten seconds of it) and,
in brackets, what ran in it: moving and streaming, trees, water, ground, street trees and water, era and shadow, draw.
Time none of those account for is "outside the frame" (slices of far building, the worker, the browser). It has no
limit on the page: the timed walk holds it to the baseline.
