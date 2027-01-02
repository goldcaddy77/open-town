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

The `paddle` feature (`features/paddle`: a canoe and a kayak) moves on Open Cambridge's boat code:
`river/sculling.mjs` (the stroke, the drag and the turn) and `viewer/rowing-stroke.mjs` (the share of a stroke spent
pulling), at their own paths, read at commit `fca54b05363205497a44dc854a9fa12e75c84433` (MIT License, the same credit
as above). One change is made inside `river/sculling.mjs`, marked `OPEN TOWN CHANGE (CAD-3790)` in the file: `rowQuad`
takes an optional last argument with the numbers that were constants at the top of the file (pace, drag, strokes a
minute, turning), whose defaults are theirs, so the crew boat moves exactly as before. The canoe's and the kayak's own
numbers, their hulls and their paddles are written here. Their boat models, the oar look and all data, photos, film and
music are not included.

The round map (`features/minimap`) follows the idea of Open Cambridge's small map of where you are (a disc that
turns with you, north marked), MIT License, the same credit as above. Its code is written here; none of Open
Cambridge's code, photos, film, soundtrack or building models are included.

The `car` feature (`features/car`) drives with Open Cambridge's own code, kept at its own paths and as they wrote it:
`viewer/take-wheel.mjs` with the files it imports, and `viewer/ride-camera.js` for the following camera, read at
commit `fca54b05` (MIT License, the same credit as above). The adapter in `features/car` turns their length unit to
metres and gives them the town's ground, solids and streets; the car is drawn as one plain shape made in code. None of
their car models, photos, film or soundtrack are included. Two tests in their `viewer/take-wheel.test.mjs` (a curb slows
the car, and wild drives stay on mapped roads) need Cambridge's map data, which we do not copy, so they fail here.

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

The worn look of streets (`engine/src/render/paving.ts`, put on the `ribbon` recipe's road, sidewalk and curb) ports
the grain tile of Open Cambridge's `viewer/paving-grain.mjs`, the road's stones, age, patches and cracks from
`viewer/avenue-asphalt.mjs`, and the sidewalk slabs and stone curb from `viewer/paving-stone.mjs`, read at commit
`fca54b05` (MIT License, the same credit as above). The road's weathering there is adapted from Boston Drive, MIT License,
Copyright (c) 2026 acoh64 and Boston Drive contributors; its license is `viewer/BOSTON-DRIVE-LICENSE`. Its avenue lane layout, drains, grates, street paint and leaf
litter, and all of its data, are not included.
The `parked` look (made-up cars along the curbs) draws with Open Cambridge's own cars, MIT License, the same credit as
The parked cars (made-up cars along the curbs and in the driveways, on a `ribbon` layer that says `parked: true`) are drawn with Open Cambridge's own cars, MIT License, the same credit as
above, at their own paths as of commit `fca54b05363205497a44dc854a9fa12e75c84433`: `viewer/vehicles.js` (the bodies;
brought up to that commit, byte for byte, with `viewer/coachwork.mjs`, `viewer/coachwork.json` (their reduced CC0 car bodies),
`viewer/portrait.mjs`, `viewer/portrait.json` and `viewer/portrait-small.json` (CC0 heads), which it imports) and
`viewer/parked-cars.mjs` (fills the spaces, picks the near cars, one instanced draw for each kind of body). Their file
`parked-cars.mjs` has three small edits marked `OPEN TOWN EDIT`: no import of `curb-clearance.json` (it is Cambridge
data), a street may carry its own fill (the town's setting `parked.fill`; 0 draws none), and the table of spaces comes in
with the makers. The spaces are made by rule here from the town's own roads, driveways, houses, trees and poles
(`engine/src/parked.ts`), and the adapter (`engine/src/render/parked-cars.ts`, with `engine/src/recipes/parked.ts`)
turns our metres into their unit and supplies the paint, body and shade makers their traffic module keeps inside
`viewer/walk-traffic.js`. Every car drawn is an illustration and none is a car anyone saw.

Not used from these, and why: `curb-clearance.json` and the inventory of Cambridge's curb spaces (Cambridge data; ours are
made by rule); `RESIDENTIAL_FILL` and `OTHER_FILL` (the town's `parked.fill` replaces them); `reserved` and the `traffic`
fades in `parkingLayer` (they serve their Drive and simulated traffic, which this town has none of); from `vehicles.js`
everything but `bodyGeometry`, `vehicleRandom` and `PAINT_MARK` (people, bikes, trucks, fleets and finishes of moving
traffic); and `viewer/walk-traffic.js` itself (it needs their traffic data), whose paint, wheel-spin, lamp and damage
shading is not carried: the adapter's paint only takes each car's colour and fades a far car out. The heads in
`portrait*.json` load with `vehicles.js` and are never drawn.

Third-party notices for bundled libraries (three.js, MIT; earcut, ISC) stay beside the code
they cover. Data published by a town is credited on that town's credits panel and in its release
manifest, under the terms each source states.

The movement code of Open Cambridge (the bike, car, boat, drone, walking and riding-camera files under `viewer/` and
`river/`, with their tests) sits in this repository at its own paths, byte for byte but for the one marked change in
`river/sculling.mjs` named above, as of commit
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
included.
