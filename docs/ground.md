# Ground

`engine/src/ground.ts` owns ground height. `height(e, n) = base(e, n)`, lowered by local cuts. The base is flat now; a per-chunk heightfield can replace `base()` later without touching a cut. The viewer builds one `Ground` and everything goes through it: `ctx.query.groundHeight`, the ground mesh, recipe placement (`RecipeContext.groundHeight`: props, trees, `surface` paving, front walks, barriers; road strips, curbs and sidewalks use `RecipeContext.baseHeight`, so a driveway cut does not pull them down) and walker collision (`blocks`).

## Cuts

A cut is one convex polygon plus an axis. At `from` (street end) the floor meets the base. At `to` (house end) the floor sits `sill_m` from the base there (the garage drop below the base there, so negative; tying it to a home's first floor waits for the home link). Between them the depth is linear along the axis. `from` and `to` must bound the polygon along the axis: past either end the depth stays clamped, but the drawn floor and walls only interpolate between polygon vertices. Both ends are relative to the base, so a cut works unchanged on real terrain. A concave outline is several cuts. Rings may be closed (GeoJSON repeats the first point); closing and repeated vertices are dropped.

## Mesh

`mesh(min, max, cell)` returns three flat triangle lists in the town frame `[e, h, -n]` (x east, y up, z south), so the lists drop straight into three.js: `ground`, `floor` and `walls`. Ground and floor triangles face up. It builds a grid, drops what is inside a cut and clips triangles that cross a cut edge against the convex polygon (`subtractConvex`). The pieces share their cut lines exactly: no overlap, no gap. Cut floors and walls are clipped to `[min, max]`; a cut that only touches that rectangle draws neither. With no cuts the ground is the plain grid.

## Walls

`walls()` lists the retaining walls: the part of each cut edge deeper than 15 cm. `collisionWalls()` keeps the part deeper than half a metre; those stop a walker (`blocks(from, to)`). A stretch of edge that lies inside another cut, such as the seam between two cuts, is no wall. The `walls` mesh list is not limited to those: it draws every edge from the base down to the floor, all the way to the point where the floor meets the ground, so a ramp has no see-through sliver at its shallow end. Only the seam inside another cut is left out. The 15 cm and half-metre limits apply to `walls()` and `collisionWalls()` only. Driveway entities (`driveway.kind` of `flat` or `cut`, `driveway.garage_drop_m`, `driveway.home`; keys in `packs/street-keys`) build the cuts: `planDriveway` in `engine/src/driveway.ts` turns a convex `cut` outline into a `Cut` whose street end is the end nearer a road.

`collisionWalls()` is cached, since `blocks` runs on every step; the cache is dropped when the number of cuts changes.
