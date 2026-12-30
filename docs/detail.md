# Detail by distance

`engine/src/scene/detail.ts` holds the rules; `houseGroups(house, box, placed, level)` in `geometry.ts` builds each level.

- L0 under 60 m: every part. L1 from 60 to 150 m: flat opening cards, box porches and decks, no railings, posts, lights, vents, number plates or fixtures. L2 beyond 150 m: the solid body and the roof.
- `levelAt(distance, current)` has 10 m of hysteresis: a level changes 5 m past its edge going out and 5 m inside it coming back.
- `BUDGET` is the table; `countScene` counts triangles per home, draw calls (one per 50 m cell and part kind) and geometry bytes; `budgetRows` turns what a page measured into rows.
- `window.__opentown.stats.budget` and `?perf=1` list every row; a row the page cannot count shows "not measured". `engine/test/detail.test.ts` holds the street scene to the phone budgets at each level.
- Live: `HouseLevels` (`engine/src/recipes/house-levels.ts`) is a `THREE.LOD` holding one merged mesh per level and tile pattern; each house is drawn in the level `levelAt(distance, current)` gives, and picking follows the level drawn. `buildHouse` takes `level`. `stats.triangles` is read from the renderer after each render.
- The page sets `window.__opentown.stats.budget` from the same rows on every update and once more when ready. Transfer comes from the browser's compressed resource sizes, long tasks are counted only after the first frame, and a row the browser cannot report stays "not measured" (first-view transfer and the two detail times are not measured by the page yet).
- The scene book draws a house with the live builders: `sceneMesh` in `geometry.ts` builds the shell and roof as the `building` recipe does (`houseShell`) and each part with `buildHouse`. A part kind with no builder is listed in the snapshot as `not_drawn`, never drawn as a box.
- The town draws siding and roofs from the tiles of `materials.ts` (`wallPattern` in `surface.ts` picks the wall tile): one mesh per pattern, so draw calls follow the patterns, never the houses. House parts take the tile of their kind (`patternOf`), so `HouseLevels` holds one mesh per level and pattern.
