# Detail by distance

`engine/src/scene/detail.ts` holds the rules; `houseGroups(house, box, placed, level)` in `geometry.ts` builds each level.

- L0 under 60 m: every part. L1 from 60 to 150 m: flat opening cards, box porches and decks, no railings, posts, lights, vents, number plates or fixtures. L2 beyond 150 m: the solid body and the roof.
- `levelAt(distance, current)` has 10 m of hysteresis: a level changes 5 m past its edge going out and 5 m inside it coming back.
- `BUDGET` is the table; `countScene` counts triangles per home, draw calls (one per 50 m cell and part kind) and geometry bytes; `budgetRows` turns what a page measured into rows.
- `window.__opentown.stats.budget` and `?perf=1` list every row; a row the page cannot count shows "not measured". `engine/test/detail.test.ts` holds the street scene to the phone budgets at each level.
