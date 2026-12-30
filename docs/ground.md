# Ground

`engine/src/ground.ts` owns ground height. `height(e, n) = base(e, n)`, lowered by local cuts. `base` is flat for a town with no heights, and a heightfield (`engine/src/heightfield.ts`) for one with. The viewer builds one `Ground` and everything goes through it: `ctx.query.groundHeight`, the ground mesh, recipe placement (`RecipeContext.groundHeight`: props, trees, `surface` paving, front walks, barriers; road strips, curbs and sidewalks use `RecipeContext.baseHeight`, so a driveway cut does not pull them down) and walker collision (`blocks`).

## The pack's grid

A pack may carry `data/ground/<name>.json` with `<name>.i16` beside it.

- JSON: `{ "v": 1, "crs": "EPSG:26986", "west": m, "south": m, "cell_m": 1, "cols": n, "rows": n, "unit_m": 0.01, "offset_m": 0, "nodata": -32768, "source": key, "as_of": date }`. `west` and `south` are the grid's edges in metres of `crs`. Code reads the UTM zones (`EPSG:326zz`, `EPSG:327zz`). Any other system is one a pack defines in its `projections` (a two parallel Lambert conic, keyed by the `crs` name; the town pack carries it, so no code names a place); one nobody defines is refused (`contracts/src/ground.ts`).
- `.i16`: little-endian signed 16-bit, row by row from the north edge, west to east. Height is `value * unit_m + offset_m`. Values sit at cell centres; a point between four is bilinear, and a hole at one corner is filled from the others.

Pack folders are read by publish from the folders the packs are installed from (`publishTown`'s `packDirs`). A grid never goes into a release as it is: only the chunk files below do.

## Publish

`core/src/publish/ground.ts` makes one file per chunk, beside the chunk's other files (`ChunkIndex.ground`, a `ChunkGround`; the manifest's `ground` says the cell size, whether the ground is estimated, and the source key).

- The nodes are a single lattice over the whole release, about 2 m apart (`chunk_size / ceil(chunk_size / 2)`), each the median of nine samples a metre round it, so scan noise or a parked car leaves no bump. A chunk file holds `cols x rows` nodes with both edges, so two chunks hold the same nodes along the edge they share and `base` has no step there.
- Heights are metres above the town's origin height (`frame.origin.h_m`), in 1 cm units. The nodes are stored as residuals from a plane guess, low bytes then high bytes, base64: nine chunks of 120 m come to 15 KB compressed.
- Chunks inside the box of the area's chunks that have no features of their own get a file too (listed with no layers), so the land has no hole.
- A hole of 8 nodes or less is filled from its edges. A bigger one, or land past the grid, takes the estimate below when there is one, and otherwise the nearest data, so nothing drops to zero.
- With no grid, and only when the town's setting `publish.ground_from_bases` is `true`, the ground is interpolated from the buildings' `height.base_elevation_m` (inverse distance on an 8 m lattice) and the manifest says `estimated: true`. A town that sets nothing publishes no ground and draws flat, as before.

## The engine

`loadTown` reads the chunk files of the bounding rectangle of the area's chunks (so it also takes chunks of other areas inside that box, and the ground-only chunks there, but none outside it) into `LoadedArea.ground`. `heightfield(chunks, chunk_size_m)` is `base(e, n)`: bilinear on the chunk's lattice; a point in a chunk with no file takes the nearest chunk's edge height.

The mesh is `engine/src/terrain.ts`, from the pieces `selectLeaves` (`terrain-lod.ts`) picks from where the walker stands: a quadtree of squares, split while a square is wider than 0.75 of its distance, down to 8 m squares in 2 m cells. The pieces drawn are joined into one mesh for the ground and one for cut floors and walls (two draw calls, however many pieces; the joined mesh is not culled by the camera, the whole set is under 25,000 triangles); a piece that is a plane (to a centimetre) and has no cut in it is two triangles; neighbouring pieces share their edge vertices, so there is no crack to hide (no skirt hangs below the ground). After `selectLeaves`, `sharedNodes` works out for each side of each piece the nodes of the pieces across it that fall strictly between its own (a node is a multiple of `size / cells` from the corner, so the real step decides: a flat piece with one cell can be the coarse side, and one big piece can have neighbours of several steps along a side); the town's outer edge gets none. `Ground.mesh` takes those nodes and splits every triangle with an edge on that side at them, each node at the true base height, before any cut is subtracted. A point a cut adds on such a side takes the height on the straight line between the two side nodes round it (ground, wall tops and floor alike), so both pieces agree there too. A piece's cache key holds its extra nodes: the same piece beside a different neighbour is another mesh. The pieces are chosen again when the walker has moved 4 m. From any view the pieces come to under 25,000 triangles (the test counts the triangles really built, extra nodes included, for every piece, behind the walker too). `Ground.mesh` clips each piece against the cuts as before. A town with no ground draws the old single mesh.

## What stands on it

- Roads, curbs and walks (`ribbon`) follow their own smooth height (`Way`, below), in steps of 2 m where the land is not level.
- Fences tilt to meet the ground at both ends and are cut into bays of 2 m where the ground bends away from that line; posts, pickets, trees, props, poles and hydrants stand at the ground where they are; a wire's ends are at its poles' ground. Doors and steps stand on the ground at the door, each tread down to the ground at its place.
- A building's floor is the ground under its front door (`engine/src/recipes/footing.ts`: the middle of the footprint's edge furthest along `frame.front_bearing_deg`, or the centre with none). A foundation, in the foundation colour, goes from the floor down to the ground at a node every 2 m along the footprint, where the ground is lower, and stops exactly where an opening (a garage under the house) begins, so none floats and none shows a gap. Where the ground is higher the ground covers the wall. A described house (`house`) and a compiled one are lifted whole; a finished model (`house.model`) keeps its shape, brings its lot (below), and gets the same foundation round the town's outline of it.

## The ground gives way

One rule: what is built on the ground sets the land, rather than being draped over it. It is all in `Ground.landHeight` (the scan, shaped by lots, then ways), so every distance level, the recipes and the walker see the same land. `baseHeight` stays the bare scan.

- **Roads, curbs and sidewalks** (`engine/src/way.ts`). A `Way` takes the scan under its centreline every 2 m, smooths it over 8 m each way (the window stays symmetric at the ends), and adds a cross tilt from the scan at its two outer edges (at most 10%) and a crown: the middle of the road is `crown_m` above its edges (spec `crown_m` or the feature's `road.crown_m`; the viewer's default is 6 cm on a town with ground heights, 0 on one without, so a flat town draws as before). The road strip is cut into six columns across when crowned. Under the strip the ground is set 3 cm below the way's surface, and blended back to the scan over 1.5 m beside it. `Ground.mesh` leaves the strip's outline (the same mitered quads) open, so no coarse triangle can lie above a road, curb or sidewalk. `roadWays` builds the ways once; the viewer gives them to the ground and to `ribbon` (`RecipeContext.ways`).
- **Bridges.** A road with `road.bridge` true, or `road.layer` above 0 (it passes over another), is a straight line in height between its two ends, with no cross tilt; the ground below is left alone (no hole, no lowering).
- **A finished model brings its lot** (`modelLot`). The model stands at the height that fits its drive and front walk to the street: the scan at the street end of its apron (its front-most ground point, where the front walk meets the street, with no drive), not at its origin, where a house on a slope stood too low or too high for its yard. Under the hull of its walls, drive and apron (vertices up to 0.5 m) the ground is that height; it blends back to the scan over 3 m. The drive's cut is taken from that height, so the drive goes down by its drop as on flat land, and the apron follows the ground from there to the street.
- **Water.** A `surface` layer with `level: true`, or any outline over 2,000 m², is drawn level at the height of its low shore (the 10th percentile of the ground along it, so one stray vertex does not sink it), as the outline's own triangles. It is not split to follow the ground.

## Cuts

A cut is one convex polygon plus an axis. At `from` (street end) the floor meets the base. At `to` (house end) the floor sits `sill_m` from the base there (the garage drop below the base there, so negative; tying it to a home's first floor waits for the home link). Between them the depth is linear along the axis. `from` and `to` must bound the polygon along the axis: past either end the depth stays clamped, but the drawn floor and walls only interpolate between polygon vertices. Both ends are relative to the base, so a cut works unchanged on real terrain. A concave outline is several cuts. Rings may be closed (GeoJSON repeats the first point); closing and repeated vertices are dropped.

## Mesh

`mesh(min, max, cell)` returns three flat triangle lists in the town frame `[e, h, -n]` (x east, y up, z south), so the lists drop straight into three.js: `ground`, `floor` and `walls`. Ground and floor triangles face up. It builds a grid, drops what is inside a cut and clips triangles that cross a cut edge against the convex polygon (`subtractConvex`). The pieces share their cut lines exactly: no overlap, no gap. Cut floors are cut from the same grid triangles as the ground, and a wall is split where it crosses the grid lines, cell diagonals and the fan edges added by shared side nodes, so on curved ground floor, walls and ground share every vertex on a cut line. Cut floors and walls are clipped to `[min, max]`; a cut that only touches that rectangle draws neither. With no cuts the ground is the plain grid.

## Walls

`walls()` lists the retaining walls: the part of each cut edge deeper than 15 cm. `collisionWalls()` keeps the part deeper than half a metre; those stop a walker (`blocks(from, to)`). A stretch of edge that lies inside another cut, such as the seam between two cuts, is no wall. The `walls` mesh list is not limited to those: it draws every edge from the base down to the floor, all the way to the point where the floor meets the ground, so a ramp has no see-through sliver at its shallow end. Only the seam inside another cut is left out. The 15 cm and half-metre limits apply to `walls()` and `collisionWalls()` only. Driveway entities (`driveway.kind` of `flat` or `cut`, `driveway.garage_drop_m`, `driveway.home`; keys in `packs/street-keys`) build the cuts: `planDriveway` in `engine/src/driveway.ts` turns a convex `cut` outline into a `Cut` whose street end is the end nearer a road.

`collisionWalls()` is cached, since `blocks` runs on every step; the cache is dropped when the number of cuts changes.

- **Open edges.** Where the ground is open under a way it was given, the ribbon draws curb risers between road and curb, a skirt 0.5 m deep under the strip's outer edges, and a face across each end of the line, so no sky shows through beside a curb or sidewalk. A town with no heights has no ways and draws none of them.
- **Road attributes.** `road.bridge`, `road.layer` and `road.crown_m` are core attributes (core 1.0.11).
