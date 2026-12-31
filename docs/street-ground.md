# The street on real ground

How the ground, the roads and the water meet when the town has ground heights. It adds to `docs/ground.md`; the code is `engine/src/ground.ts`, `way.ts`, `seams.ts`, `terrain-lod.ts` and the `ribbon` and `surface` recipes. A town with no heights has no ways and no water to set, and draws as it did, except at its curbs.

## Sidewalks stand 15 cm

A curb and the sidewalk beside it stand `CURB_HEIGHT_M` = 0.15 m above the road's edge (the 2021 scan read 13 to 15 cm). A layer may say its own `curb_height_m`. Where a drive crosses the curb it drops to a 2 cm lip. The curb's face (the riser between road and curb) is drawn with or without ground heights, and keeps the colour of the curb mesh it is part of.

Both ends of every drop are closed with a face across the curb's width, from the lip up to the curb: for one drive, for two drives close together, and for a drop that runs to the end of the line (the face across the line's end is cut into a curb band and a walk band, so the band that drops ends at the lip). Under the walk's inner edge, where the curb drops, the walk's side is closed as before.

Poles, hydrants and signs, and the walker's eye, stand on the top of the sidewalk where they stand on one: `Ground.standHeight` (and `RecipeContext.standHeight`, used by `prop`) is the strip's top inside a way's strip, else the land. The land under a strip is 3 cm below the way's surface, so `height` alone would bury them.

## Skirts reach the ground

Where the ground is open under a way, a skirt hangs under the strip's open edges and a face closes each end of the line. Each is as deep as the lowest land within 1.5 m all round its corner, less 10 cm, and never less than 0.5 m, so it reaches the ground however far down the land falls (a road on a 2 m bank, a side road meeting a lower road). Every face that meets at a corner reaches the same depth there, so no slit is left between them.

Strips and faces along a way are cut at the way's height nodes (`Way.bends`), whatever range they cover. A piece of curb and the road beside it then hold the same vertices on the edge they share, to the millimetre.

## Water

`Ground` takes `waters`: an outline and a level. The level is the low shore of the **scan** (`shoreLevel`, the 10th percentile of the scan along the outline), found from `RecipeContext.scanHeight` so the water's own lowering of the land does not feed back into it. `watersOf` (in `surface.ts`) lists the outlines of a layer, and the viewer gives them to the ground and to the `surface` recipe, which draw from the same level.

The ground gives way to water as it does to a road: the outline is a hole in the ground mesh (cut into convex pieces by `triangulate`), and within `WATER_BLEND_M` = 1.5 m of it the land is set just below the water (`WATER_SINK_M` = 5 cm) and blended back to the scan. So no ground triangle lies above the water inside the outline, the shore meets it with no gap, and land that the scan puts higher than the water is carved away. A skirt hangs from the water's edge down to the land beside it. No tree or fence is moved: they stand on the land where they are, and near a shore the land has changed a little.

## No cracks

Every edge between two pieces of ground, and between the ground and a way's opening or a pond's, holds the same points:

- A clip point is computed the same way whichever triangle holds the edge (`crossing`): on a grid line it comes from the cut's own edge alone, otherwise from the edge's ends in a fixed order. Two pieces that meet there get the same vertex to the last bit.
- A cut that does not reach a triangle splits nothing (`subtractConvex`), so no vertex is added to an edge a neighbour does not have.
- Where the ground meets an opening, its vertex is the land there (not the straight line between two side nodes), so it sits at the strip's or the water's height.
- `healSeams` (run when the pieces are joined, in `Terrain`) splits any triangle at a vertex of another that lies on its edge. What is left of a seam is a vertex the other piece also holds.
- At the corner where two ways' openings meet, a weight within a nanometre of full counts as full, so float noise does not pick between two heights.

## Triangles

A real scan is never flat to a centimetre, so a piece counts as flat within `FLAT_M` = 4 cm of the two triangles it would be drawn as, and the allowance grows by 3 mm a metre past `NEAR_M` = 30 m from the walker (`flatWithin`). It is tested on a lattice 2 m apart for pieces up to 16 m. A piece within 30 m that is not flat is drawn with a cell every 2 m, the scan's own lattice, so what stands on it is within the 4 cm of the land; a piece farther than 90 m is drawn in 2 cells, not 4. The test builds the noisy block's town and counts the triangles really built from several views: under 25,000, and flat land is two triangles a piece.

## Cost of a lookup and of the strips

- **A lookup looks only near the point.** `Ground` keeps ways (by their road pieces), lots, ponds, cuts and the openings in a bucket grid (`spatial.ts`, 16 m a bucket), so `landHeight` and `height` test only what lies in the point's bucket, however many roads and driveways the town has. Heights already worked out are kept by point (up to 400,000), so the many samples of a skirt and the corners shared by faces are worked out once. The index and the memory change no height. `Ground.work` counts the uncached lookups and the things each looked at; `engine/test/street-cost.test.ts` holds that count flat from 8 roads to 60 roads with 300 driveways.
- **A skirt takes nine samples** (the corner, four at 1.5 m, four at 0.75 m) round each corner, not seventeen.
- **A way's surface is cut only where it bends.** The profile's nodes every 2 m are thinned to those a straight run between neighbours would miss by more than `BEND_M` = 2 cm anywhere across the strip (`Way.keep`); the surface is the line between the nodes that stay, so strips, curbs, faces and skirts cut at them (`Way.bends`) lie on it and share their points.
- **A road is cut across in as few pieces as hold its crown to 2 cm** (`crownColumns`: two for the default 6 cm crown, one with none). The face across a line's end uses the same cuts.
- **A flat sheet of paving** (a driveway, walk or patio the recipe draws itself, on a town with no ground heights) counts the land as flat within `FLAT_M` = 3 cm, so it is cut only where the land bends by more.

## Paving is part of the ground

On a town with ground heights, a driveway, a walk or a patio is not a second sheet over the ground: the ground's own triangles are split along its outline (`Paving` in `ground.ts`, laid in `Ground.mesh`). What lies inside is drawn as paving, what lies outside as grass, and both hold the same points (the height at a clip point is `top`, as for a cut or a road), so neither can lie above the other near or far, whatever the lift or the piece's size. The old sheet followed the scan to within 3 cm, lifted 2 cm, under a grass that followed it to 4 cm and more with distance; wherever the grass was the higher one it covered the paving.

- **Outlines.** `pavingsOf` (in `surface.ts`) lists the outlines of a layer that are neither water nor a cut driveway. The outline may bend: it is cut into convex parts (`convexParts`: its triangles, merged while the two make a convex polygon), each of which cuts the convex pieces of ground cleanly. With `groundPaves` on, the `surface` recipe draws water only.
- **Overlap.** Outlines take ground lowest rank first (`PAVING_RANK`: a driveway, then a walk, then a patio; the same rank, the earlier one). Each takes only what the ones before left, so one wins the same way every time and nothing flickers. `Ground.pavingAt` names the winner at a point, so a tap on paving names its feature.
- **What stays.** A cut driveway's floor and walls, a finished house's own drive and water are as they were. Where paving runs under a road, curb or sidewalk, or a pond, the ground is open there already, so the paving ends at that edge and meets it with the same points. A town with no heights draws paving as before.
- **Weight.** A piece holding paving is still flat when the land is: the outline is cut out of its two triangles, so flat land costs a few triangles a drive, not a cell every 2 m. A piece is found by a grid of its box (`layPaving`), so an outline is tested against the pieces beside it only. The test holds the invented block repeated to about 1,500 outlines under 45,000 triangles of ground and paving in every view, and counts the paving triangles one rebuild cut with (`Ground.work.clips`).
- **Seams.** `Terrain` keeps one mesh a paving material and joins them as the grass: `healSeams` splits a triangle at a vertex of the other list that lies on its edge, so grass and paving hold the same points where they meet.
- **Far outlines are simpler.** A piece carries `simplify` (`simplifyWithin` in `terrain-lod.ts`): 0 within `NEAR_M` = 30 m, and past it the metres one phone pixel spans at about twice the nearest a piece of that side can be (a piece is not split once it is within 0.75 of its side), rounded down to 5 cm, 10 cm, 20 cm and so on. It depends on the side alone, so a piece keeps its level as long as it is drawn and walking never rebuilds it for the outline; only a piece holding a paving that level can change (`Ground.simplifiable`: a curved one, or one small enough to join the grass) carries it, and any other is level 0. `Ground.mesh` cuts the ground with the outline simplified that far (`simplifyRing`, Douglas-Peucker from the first corner and the one farthest from it; a result that crosses itself is refused and the whole outline is drawn), so grass and paving still share every point; a paving whose box is under 12 times that is a few pixels across and joins the grass. The simplified parts are made once a level for each outline, when first drawn. `pavingAt` still tests the whole outline. A flat piece is still one or two cells whatever crosses it. The test holds 1,450 curved outlines of 20 to 60 corners each, on noisy ground, under 45,000 triangles from three views (about 610,000 without simplifying).
