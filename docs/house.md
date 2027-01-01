# House description

A house is written down part by part, in a closed vocabulary (`contracts/src/house.ts`). Attribute keys live in `packs/house-keys/`.

## Frames

```
          back (u runs right to left on this page)
        +-----------------+
 left   |                 |  right
 u: back|   building box  |  u: front
 to front                  |  to back
        +-----------------+
          front (street) u: 0 -> W, left to right as seen from the street
```

- Sides are `front`, `right`, `back`, `left` as seen from the street facing the house.
- On every side `u` runs in metres from the left end as seen by someone outside facing that wall.
- `v` runs up from the first floor level, not the ground. A garage door under the house has a negative `v`.
- `w` and `h` are metres.
- A part names a side and `u`, never a footprint edge. The engine finds the wall by casting a ray inward at `u`.
- The building box is the footprint's bounding rectangle turned to the bearing snapped to the wall that faces the street.
- `form.frame` gives each home `{ u0_m, width_m, first_floor_m }`. Today's `homes` spans run right to left, so on the front `u0 = W * (1 - span[1])`, and on the back `W - u0 - width`.

## Vocabulary

Part kinds are the closed list in `contracts/src/house.ts` (`side` and `finish` are markers, not drawn). Every part has a stable `id`, a slug given once and never renumbered (`front.f2.w3`).

Colour is indirect. Parts name a finish role (`wall`, `trim`, `door`, `shutter`, `roof`, `foundation`, `porch_floor`, `railing`, `garage`). A `finish` entry per home gives each role its colour. A plan never carries a finish. Missing finishes are filled from `wall.*`, `trim.color` and `roof.*`.

## Rules

- `form.parts` is a map of entries: `<home>/<part id>` on a building (`*` for the whole building), `<part id>` on a plan. An entry is a partial part, or `null` for "not there". The merged part must pass the full schema, or it is dropped and listed as an issue.
- An entry's `id` is its key (the part id after `<home>/`). Leave it out, or give the same; a different `id` drops the entry and lists it. A patch holding only placement (`u`, `v`, `w`, `h`, nothing else) is valid with no `kind` when another claim for the same entry gives the kind; with none anywhere the entry is dropped and listed. Each field keeps the source of the claim that set it, so a photographed part placed by a guess shows `observed_photo` with the position `estimated`. The same rules hold from the database and from a file.
- Each home lists its exposed sides. A part on a party wall is dropped and listed as an issue.
- A plan is an entity (`house_plan`) declared in a pack's `entities`. `plan.ref[<home>]` names it; `plan.mirror[<home>]` is its own claim, since sameness and handedness have different evidence.
- Mirroring maps `u` to `length - u - w`, swaps left and right sides, and flips turning steps, sidelights, railings and a deck's stair edge. Mirroring twice returns the part.
- Part centres scale by copy width over plan width; sizes do not. A width more than 5% off is `fit: poor`.
- Merge order, per part and per field: own confirmed, plan confirmed, own recorded, plan recorded, own guess, plan guess, the estimator. Confirmed is `surveyed, measured, observed_photo, seen`; recorded is `recorded, reported`; guess is `derived, estimated`. A plan's fields are capped at the weaker of the reference's and the mirror's tier.
- `{ agrees: <hash of the plan part> }` means "looked at on this home, same as the plan". If the plan part changes the new value applies and the home gets `plan_changed_after_check`.
- `house` is written by `estimate()` after homes, frames, mirrors and guessed parts, and before doors and walks. Each part keeps its own method; nothing is marked estimated that is not.
- Never copy or mirror one half of a two-family onto the other without evidence.

## Blocks

A building can be written as a few overlapping blocks (`form.blocks`, a key of the core pack), each with its own walls, height and roof. A house with a low back room, a cross gable or a raised corner is then drawn that way, not as one tall box under one roof. A pack writes it as one claim per building:

```json
{ "key": "form.blocks", "value": [
  { "ring": [[lon, lat], ...], "eave_m": 5.2, "top_m": 8, "roof": "gable", "ridge_bearing_deg": 90 },
  { "ring": [[lon, lat], ...], "eave_m": 2.6, "top_m": 3.4, "roof": "shed", "ridge_bearing_deg": null }
] }
```

- `ring` is longitude and latitude, at least three points, no crossing. `eave_m` and `top_m` are heights above the building's base. `roof` is `flat`, `shed`, `gable` or `hip`; `ridge_bearing_deg` means what it means for the building's own roof (null takes the block's long axis).
- Each block is a whole small building in the building's one wall and roof finish. Overlaps are allowed: no join is worked out, the taller block hides the other. A triangle wholly inside another block is not drawn, and only the largest block gets the shaded band under its eave.
- The foundation, the tap target and the solid a walker bumps into still come from the building's outline. `side`, `u` and the box come from the outline too, so parts already written stay where they are.
- The roof height at a point (for chimneys, dormers and solar panels) is the tallest block there. A guessed window (`estimated`) is left out where it would stand above the eave of the wall behind it; one that was seen or measured is always drawn.
- A block's edge or vertex within 0.1 m of the outline is moved onto it: windows sit nearly flush on the outline's wall, so a block standing 6 cm proud would bury them.
- A block more than 0.3 m outside the outline, with its top under its eave, or with a broken ring (a point that is not a coordinate, fewer than three points, no area, a ring that crosses itself), a roof that is not one of the four, or a height that is not a number, is dropped and listed as an issue (`block_outside`, `block_top_under_eave`, `block_ring`, `block_roof`, `block_height`, `block_ridge`, `block_invalid`). With none left the house is drawn as one shell, as without the key.
- The far shape is the same shell, so a house does not change shape as you walk up to it. A `roof` part does not change a house with blocks: each block has its own roof.
- On a house with blocks whose eave is under 2.8 m, the first floor drops from the set foundation height until 2.2 m of wall is left, and never below 0.15 m (`floorHeightM` in `contracts/src/blocks.ts`, used by the estimator and the engine). The door, its steps and the windows follow. Without it a low cape gets windows like letter slots.
- Where two blocks have a wall on the same plane, the one that hides the other (the taller, else the earlier) keeps it; a wall triangle that only partly overlaps the other's is drawn by both, in the same finish.

## Drawing it

`engine/src/house/frame.ts` turns a side, `u` and `v` into a point and normal on the real wall (`wallAt`, `placeOnWall`); a part that lands on a party wall, or over a corner or jog, is refused. Extra footprint points along one straight wall (every wall under the part within 3 cm of the wall at its middle and facing the same way) are not a corner, so a part may cross them; a notch under the part still refuses it. `engine/src/house/parts/<kind>.ts` holds one builder per kind, listed one line each in `parts/index.ts` (no `import.meta.glob`; `.gitattributes` merges that file by union, so two builds that each add a kind do not conflict). Every kind with a builder is drawn, and has its own page in `docs/house/<kind>.md`; other kinds are kept in the description and not drawn yet. `engine/src/house/materials.ts` has `finish(role, pattern, colour)`, plain colours for now.

The `building` recipe draws a building that has a `house` value from it. The whole shell is drawn blank, with the parts on it and no textured windows. A building the town has no `house` value for builds as before.

## Composing from files

`composeBuilding(own, plans, refs, mirrors, frames, box)` in `core/src/compose/house.ts` is the pure step from claims to one `House`; `elevationSvg(house, side)` in `core/src/compose/elevation.ts` draws one side. `opentown house check | compose | elevation | review FILE [--side S]` runs them on a JSON file (shape: `HouseFile` in `contracts/src/house.ts`), with no database. `opentown house export --town ID --home LABEL [--out FILE]` writes that file from the town's database: the building's box, frames, own claims, plans, references and mirrors, from the same claims, values and settings the estimate step composes from (`houseParts`), so `compose` on it gives the house the estimate stored. `LABEL` is `KEY/HOME`, a building's key, or a home id only one building has; the rest is refused naming the candidates. `check` fails on a finish on a plan, a plan version that drops an id its predecessor had (`previous_plans`), an invalid part, a conflict, or a missing home or plan. Party-wall parts, poor fit and `plan_changed_after_check` are listed and do not fail it.

`review` prints `{ "review": [{ "home", "concerns": [{ "code", "parts" }] }] }`: the homes with `plan_changed_after_check` or `fit_poor`, by home id, each with the parts concerned (the changed parts, or for a poor fit every part the home inherits). `routeFix(home, part, plan, own, refs, planId)` says where a wrong tap on an inherited part goes: `{ to: "plan" }` when no other copy has an `agrees` for the plan part's present hash, else `{ to: "exception", pairs }` with each (this home, other copy) pair listed. `opentown house route FILE --home LABEL --part ID` prints that answer as JSON: the home's plan is the one its reference names. `promoteToPlan(home, own, size, evidence, planId)` turns a home's confirmed entries into plan claims and leaves `agrees` entries (same method, source and day) on the home, with a reference and an unmirrored mirror claim. `opentown house promote FILE --home LABEL --plan ID [--scope S --width M --depth M] [--method M --confidence C --source-key K]` prints `{ plan, own, ref, mirror }` as JSON and writes nothing: set `plans[ID]` and `refs[HOME]` to them, `mirrors[HOME]` to `mirror` and `own` to `own`, and the home composes to the same parts. The size and the evidence come from the options, else from the home's present reference and its plan; one with neither is refused by name (`missing --width`). A plan id already in the file is refused. An unknown home, part or plan exits 1 and says which.

The hash in `{ agrees }` is `partHash` of the plan part as merged in plan space, before mirror and fit, so every copy shares it. An `agrees` counts only from a confirmed own claim. Without a mirror claim a reference counts as an assumed mirror, so inherited parts show as estimated. Whole-building entries (`*/<id>`) are merged once and are in the building frame; `<home>/<id>` entries are in the home's box. Home-box `u` moves into the building frame on front and back.

## In a release

`estimate()` runs the house steps in this order: heights, front, homes, guessed colours, home boxes (`form.frame`), mirrors (`plan.mirror`), `composeBuilding`, doors, walks. Plans come in as input (`EstimateInput.plans`, with the raw claims on `form.parts`, `form.frame`, `plan.ref` and `plan.mirror` in `house_claims`). `core/src/compose/estimate-house.ts` holds the steps; each output is its own claim with its own method.

- A building nobody has described still gets a `house` and a frame claim: the estimator gives each home on a published building a door and a window per bay per storey on every exposed side no other source describes, its size, pairs, spacing and sash set by age, style and key (`core/src/estimators/parts.ts`), each as an `estimated` entry in the home's own box. A side is described when any part or `side` marker is on it, in the home's own claims, the whole building's, or its plan's (mirrored when the home is). Stacked homes share a box: each takes its storeys and its own ground door. Windows stay under the eave. A `deck`, `garage_door`, `dormer`, `cross_gable`, `chimney` or `solar` on a side says nothing about its windows, so it does not mark the side described. A deck 0.4 m or more above the ground on a side other than the front, where no door is described, gets one estimated glass door (`deck.door`), and the estimated windows it would cover move or are dropped. Buildings outside a published area get nothing. A `house` value another source gives whole (a person saw it) is kept, and its doors feed the walks.
- A box a claim gives wins per home; the estimator fills the other homes from the `homes` spans and `estimate.foundation_m`, and a home at the end of a row shows that end only.
- A plan is drawn as the left-hand half of a pair (party wall on its right, as seen from the street). With a reference and no mirror claim, the estimator writes `plan.mirror` from which side the party wall is on, as `estimated`; a home with no party wall, or one on each side, gets none.
- A building whose records name no home has one, `main`. A home id is its number (and unit), lowercase.
- The composed `house` is written as `derived` (`estimated` when every part is a guess). Each part keeps its own method in `p`. A confirmed part is never turned into an estimate; a plan part is capped at the weaker of its reference and its mirror.
- The front doors of the house give `door.positions` (and so the walks): the wall at the door's middle is found by the same ray the engine casts (`core/src/compose/frame.ts`, held to the engine's by a test), the steps are the `steps` part under the door, or the home's floor height. A home with no door part keeps its estimated door, unless that door fits nowhere on its wall: then it has no door and no steps.
- Estimated windows and doors keep at least 4.5 cm of straight wall past both ends at every spot they try, the first included, so the outline and bearing the page draws (rounded as publishing rounds them) still accept them. The estimator judges that rounded outline itself: the footprint goes through longitude and latitude and `round7` (`core/src/compose/published.ts`, the one rounding publishing uses) before the building frame is made, so a jog of a few millimetres in the middle of a part cannot turn its rounded edge away from the wall. A home whose estimated front door fits nowhere on its wall gets no door, and no estimated steps up to a blank wall.
- The code fingerprint covers `core/src/compose/*`, the estimators and `contracts/src/house.ts`, so a rule change composes again everywhere.
- A building of more than 12 homes publishes a shortened `house`: homes that own no part and whose finishes match the others' are left out, and one set of finishes is carried with `shared_finishes: true` (the engine gives it to any home without its own). The drawing is the same; the missing homes are not lost data. `quality.house` below counts the whole value.
- Publish adds `quality.house` to the manifest: `buildings` drawn, `described` and `share`, `homes`, `parts` by origin (`own`, `plan`), `issues` by code, and `dropped` (parts refused: `part_on_party_wall`, `invalid_part`). `houseQuality` in `core/src/publish/quality.ts` is the pure function. A dropped part that a confirmed claim describes carries `confirmed: true` on its issue; publish refuses the release and names the building and part (`confirmedDrops`), while a dropped guess is only listed.

## New fields

- `deck.steps`: `front`, `left` or `right`, the edge a stair runs down from. Optional; mirroring swaps `left` and `right`.
- `chimney.in_m`: metres from the wall to the stack's centre, so it stands inside the roof. Optional.
- `solar`: a new kind with `side`, `u`, `w`, `in_m` (wall to the panel's lower edge, in plan) and `depth_m` (in plan).

## Part kinds

What is true of one kind lives in that kind's page under [`docs/house/`](house/), named after the kind (`docs/house/window.md`). A build that adds or changes a kind edits only its own page. Nothing here lists the kinds.

## Tapping a part

A tap returns the part under the pixel (`Hit.part`), and the panel shows it before the house: the part's name, one sentence on how it is known, then the house's own address and rows. The sentence is `partSentence` in `engine/src/house/words.ts`, from a part's provenance `p` plus the entry's optional `as_of` and the home's optional `mirror_assumed`:

- own, `observed_photo`: "Checked against a photo, 20 Dec 2026" (the date is left off when the claim has none)
- own, `seen`: "Seen on site"; other own methods use their plain name ("Measured", "Recorded"...)
- from the plan, not estimated: "From the shared plan, not yet checked on this home"
- `estimated`, whoever it came from: "Estimated", or "Estimated: assumed to be the mirror image of its plan" when the home's mirror claim is itself an estimate (`mirror: true`, method `estimated`)
- when the position is known less well than the part: ", position estimated" follows

An estimated part always starts with "Estimated". `as_of` is kept on a part only when its method is `observed_photo` or `seen`.

## Look-alike homes

`opentown plan-candidates FILE [--json]` (`core/src/compose/plan-candidates.ts`) reads a JSON array of homes (`id`, `ring`, `eave_m`, `peak_m`, `floors`, `year`, optional `front_bearing_deg`) and prints groups of homes that look alike in footprint shape (handed copies count), width (within 10%), depth (within 5%), eave and peak (within 50 cm, when both are known) and year (within 10 years). A home with an omitted field in the JSON counts as not on the record for it. Each pair is **a match on the record** only when width is within 2%, eave and peak are within 15 cm and the floors are the same; otherwise it is **only alike**, with the failed test named. Every pair also prints the proof still missing: a person's word, and windows and doors that match in a photo we may use. The command proposes only: it writes no claim and no file, and a reference to a plan still needs a person.
