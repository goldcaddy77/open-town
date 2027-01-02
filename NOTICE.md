# Notice

Open Town began as a fork of [Open Cambridge](https://github.com/burhanazeem/open-cambridge),
a walkable 3D atlas of Cambridge, Massachusetts, released under the MIT License by the Cambridge
parcel atlas contributors. The renderer modules under `engine/oc/` are carried from that project
with their history kept, and remain under the MIT License. Thank you to everyone who built it.

The part code under `engine/pascal/` (walls, windows, doors, roofs, fences, trees and hedges) is
copied from [Pascal](https://github.com/pascalorg/editor), MIT License, Copyright (c) 2026 Pascal
Group Inc., at the commit named in `engine/pascal/PINNED.json`. Its licences are kept beside it. None
of Pascal's textures or models are included.

The `water` look is drawn with Open Cambridge's river water, `viewer/memorial-water.mjs` (with `viewer/river-haze.mjs` and `viewer/charles.mjs`),
carried at their own paths from commit `fca54b05` (MIT License, the same credit as above): the waves driven by wind
and gusts, foam, the shore and trees reflected from a mask of outlines, and the sun and moon glint. It is their code
with six small edits marked `OPEN TOWN EDIT` in the file (no Cambridge data imported, no river current, the shore mask's
box worked out from the water, feet scaled in the shader). The adapter is `engine/src/render/water-material.ts` and the
recipe `engine/src/recipes/water.ts`. None of its data, photos, film, soundtrack or building models are included.

The walking ground (`engine/src/terrain.ts`, stepped from `engine/src/viewer.ts`) is cut into slices with `runSlices` from `engine/oc/slices.mjs`, carried from
Open Cambridge (MIT License, the same credit as above) and not rewritten.

The `row` feature (`features/row`) moves its boat with Open Cambridge's own code, MIT License, the same credit as
above: `river/sculling.mjs` (`createQuad`, `rowQuad`, the stroke, drag and rudder) and `viewer/rowing-stroke.mjs`
(`driveShare`), at their own paths as of commit `fca54b05363205497a44dc854a9fa12e75c84433`, called from
`features/row/src/boat.ts`, which turns their unit into metres and our two oars into their keys. The shore, the start and the
pads are written here. None of Open Cambridge's data, photos, film, soundtrack or building models are included.

The round map (`features/minimap`) follows the idea of Open Cambridge's small map of where you are (a disc that
turns with you, north marked), MIT License, the same credit as above. Its code is written here; none of Open
Cambridge's code, photos, film, soundtrack or building models are included.

The window rules for houses nobody has described (`core/src/estimators/window-rules.ts`: the period from the
style and year, the width and pairing per period, and the sash patterns) port the rules of Open Cambridge's
`viewer/details.js`, read at commit `fca54b05` (MIT License, the same credit as above). Its measured houses and
data are not included.

The window glass (`engine/src/render/window-glass.ts`) ports the interior mapping and the sky reflection of Open
Cambridge's `viewer/rooms.js` and `viewer/window-sky.js`, read at commit `fca54b05` (MIT License, the same credit as
above): a close pane shows a small room that slides behind it and the sky at a grazing view, worked per pixel. The
rooms are made by rule here; none of its data, photos or building models are included.

The daylight colours (`engine/src/viewer.ts`: sky fill, ground bounce and sun) start from the trial values of Open Cambridge's lighting, read at commit `fca54b05`
(MIT License, the same credit as above). Colours only; none of its data is included.

The walker's gentle start, stop and eye height (`features/walk/src/glide.ts`, from `features/walk/src/feature.ts`) use
`steer` (speed builds and fades) and `trail` (the eye eases over curbs) from Open Cambridge's `viewer/walker.mjs`, carried
unchanged with `viewer/walker-gait.mjs`, which it imports, at commit `fca54b05` (MIT License, the same credit as above).
The adapter converts their feet to our metres. Its runner joint tables (Fukuchi, Fukuchi and Duarte, CC BY 4.0) come
with `walker-gait.mjs` and are unused here. None of its wardrobe, photos, film or building models are used.

Not used from `viewer/walker.mjs` and `viewer/walker-gait.mjs`, and why: the wardrobe, looks, dog and saved-character
code (our town has no such character); `followCamera`, `facing`, `createTrunks` and the `RANGE`/`SHOULDER` camera
constants (our camera is its own); `leap`, `fly` and `gaitOf` (no vaulting, flying or drawn body); `footSpeed`, `WALK`
and `RUN` (our top walking and running speeds stay as they were); and the gait and runner tables (no drawn walker). Only
`createMotion`, `steer` and `trail` are called.

Third-party notices for bundled libraries (three.js, MIT; earcut, ISC) stay beside the code
they cover. Data published by a town is credited on that town's credits panel and in its release
manifest, under the terms each source states.

The movement code of Open Cambridge (the bike, car, boat, drone, walking and riding-camera files under `viewer/` and
`river/`, with their tests) sits in this repository at its own paths, byte for byte, as of commit
`fca54b05363205497a44dc854a9fa12e75c84433` of [Open Cambridge](https://github.com/burhanazeem/open-cambridge)
(MIT License, the same credit as above). None of its data, photos, film, music or models are included.

The `bike` feature (`features/bike`) rides on Open Cambridge's bike (`viewer/bike.mjs` and the thumb slider's `turnFrom`
and `Held` in `viewer/ride-controls.js`, imported from their own paths). The handlebars, front wheel and bell it draws
(`features/bike/src/rig-svg.ts`) are the drawing inside `#bikeRig` of their `walk.html`, at the same commit, copied as
it is but for one word in a comment; their style rules for it are copied into `features/bike/src/rig.ts`. MIT License,
the same credit as above.

The `drone` feature (`features/drone`) flies with Open Cambridge's own flight code, `viewer/drone.mjs` and
`viewer/drone-landing.mjs`, carried at their own paths as in the paragraph above (MIT License, the same credit as
above). What is written here is the adapter around it: feet turned into metres, the town's ground, roofs, crowns and
water put in front of it, the buttons and the camera. None of Open Cambridge's data, photos, film, music or models are
The tree code of Open Cambridge sits in this repository at its own paths, as of commit
`fca54b05363205497a44dc854a9fa12e75c84433` of [Open Cambridge](https://github.com/burhanazeem/open-cambridge)
(MIT License, the same credit as above): `viewer/tree-growth.mjs` (grows a branching tree of its kind inside a crown),
`viewer/leaf-sheet.mjs` and `viewer/leaf-shapes.mjs` (paint and place its sprays of leaves), `viewer/tree-core.mjs` (the
dark body that keeps daylight out of a crown), `viewer/distant-trees.mjs` (the card and shader that draw a far tree from
a picture of it) and `viewer/bake-crowns.mjs` (makes that picture sheet). All are as they are there, byte for byte,
except `viewer/distant-trees.mjs`, which has five small edits, each marked `OPEN TOWN EDIT` in the file: its three
imports of Open Cambridge's bark, photo and survey files are left out, one trunk strip is drawn instead of two (4
triangles a far tree, not 6), the picture sheet is handed in, the sheet's two low rows are read, and its `crownSize`
(which sized a crown from their survey rows) is removed. The engine imports them from
`engine/src/recipes/tree-near.ts`, `engine/src/recipes/crown-sheet.ts` and `engine/src/render/crown-views.ts`; their scene
is in feet and the conversion to metres is made in `engine/src/recipes/tree-near.ts`, which scales the grown tree to a unit crown by
`BAKE_REACH` and `BAKE_SIZE` (`engine/src/recipes/crown-sheet.ts`) and then to the tree's own metres. The same far-tree picture is drawn for
the street's trees (`tree.ts`), the streamed town's squares (`engine/src/streaming/tile-triangles.ts`) and the background
(`engine/src/render/backdrop.ts`), all through `engine/src/render/far-trees.ts`. The picture
sheet `walk/summer-crowns.png` was made here by running their `viewer/bake-crowns.mjs`, not taken from them.
Not used: `viewer/tree-mesh.mjs` (its tie to their tree history, their park groves and bark pictures; the parts that
turn a grown tree into wood and sprays are ported into `engine/src/recipes/tree-near.ts`), `viewer/summer-canopy.mjs`,
`viewer/summer-photos.mjs`, `viewer/photo-crowns.mjs`, their finished `summer-crowns.png`, their tree data and their
`viewer/tree-growth.test.mjs` (which needs their district files). None of its data, photos, film, music or models are
included.
