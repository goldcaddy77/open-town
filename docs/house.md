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

Part kinds: `side`, `wall`, `window`, `door`, `garage_door`, `steps`, `porch`, `deck`, `bay`, `overhang`, `roof`, `cross_gable`, `dormer`, `gable`, `trim`, `chimney`, `vent`, `light`, `number_plate`, `fixture`, `finish`. Every part has a stable `id`, a slug given once and never renumbered (`front.f2.w3`).

Colour is indirect. Parts name a finish role (`wall`, `trim`, `door`, `shutter`, `roof`, `foundation`, `porch_floor`, `railing`, `garage`). A `finish` entry per home gives each role its colour. A plan never carries a finish. Missing finishes are filled from `wall.*`, `trim.color` and `roof.*`.

## Rules

- `form.parts` is a map of entries: `<home>/<part id>` on a building (`*` for the whole building), `<part id>` on a plan. An entry is a partial part, or `null` for "not there". The merged part must pass the full schema, or it is dropped and listed as an issue.
- Each home lists its exposed sides. A part on a party wall is dropped and listed as an issue.
- A plan is an entity (`house_plan`) declared in a pack's `entities`. `plan.ref[<home>]` names it; `plan.mirror[<home>]` is its own claim, since sameness and handedness have different evidence.
- Mirroring maps `u` to `length - u - w`, swaps left and right sides, and flips turning steps, sidelights and railings. Mirroring twice returns the part.
- Part centres scale by copy width over plan width; sizes do not. A width more than 5% off is `fit: poor`.
- Merge order, per part and per field: own confirmed, plan confirmed, own recorded, plan recorded, own guess, plan guess, the estimator. Confirmed is `surveyed, measured, observed_photo, seen`; recorded is `recorded, reported`; guess is `derived, estimated`. A plan's fields are capped at the weaker of the reference's and the mirror's tier.
- `{ agrees: <hash of the plan part> }` means "looked at on this home, same as the plan". If the plan part changes the new value applies and the home gets `plan_changed_after_check`.
- `house` is written by `estimate()` after homes, frames, mirrors and guessed parts, and before doors and walks. Each part keeps its own method; nothing is marked estimated that is not.
- Never copy or mirror one half of a two-family onto the other without evidence.

## Drawing it

`engine/src/house/frame.ts` turns a side, `u` and `v` into a point and normal on the real wall (`wallAt`, `placeOnWall`); a part that lands on a party wall, or over a corner or jog, is refused. Extra footprint points along one straight wall (every wall under the part within 3 cm of the wall at its middle and facing the same way) are not a corner, so a part may cross them; a notch under the part still refuses it. `engine/src/house/parts/<kind>.ts` holds one builder per kind, listed one line each in `parts/index.ts` (no `import.meta.glob`). `wall`, `window`, `door`, `garage_door`, `steps`, `porch`, `deck`, `bay`, `overhang`, `light`, `number_plate`, `fixture`, `roof`, `cross_gable`, `dormer`, `gable`, `trim`, `chimney` and `vent` are drawn; other kinds are kept in the description and not drawn yet. `engine/src/house/materials.ts` has `finish(role, pattern, colour)`, plain colours for now.

The `building` recipe draws a building that has a `house` value from it. The whole shell is drawn blank, with the parts on it and no textured windows. A building the town has no `house` value for builds as before.

A `garage_door` whose sill is below the base also draws the foundation wall down to the sill: beside each jamb (0.6 m, less where the wall jogs) and over the door. The `garage-cut` scene (`engine/src/scenes/garage-cut.ts`, test `engine/test/garage-cut.test.ts`) puts one on an invented house with its sloping drive.

## Composing from files

`composeBuilding(own, plans, refs, mirrors, frames, box)` in `core/src/compose/house.ts` is the pure step from claims to one `House`; `elevationSvg(house, side)` in `core/src/compose/elevation.ts` draws one side. `opentown house check | compose | elevation | review FILE [--side S]` runs them on a JSON file (shape: `HouseFile` in `contracts/src/house.ts`), with no database. `opentown house export --town ID --home LABEL [--out FILE]` writes that file from the town's database: the building's box, frames, own claims, plans, references and mirrors, from the same claims, values and settings the estimate step composes from (`houseParts`), so `compose` on it gives the house the estimate stored. `LABEL` is `KEY/HOME`, a building's key, or a home id only one building has; the rest is refused naming the candidates. `check` fails on a finish on a plan, a plan version that drops an id its predecessor had (`previous_plans`), an invalid part, a conflict, or a missing home or plan. Party-wall parts, poor fit and `plan_changed_after_check` are listed and do not fail it.

`review` prints `{ "review": [{ "home", "concerns": [{ "code", "parts" }] }] }`: the homes with `plan_changed_after_check` or `fit_poor`, by home id, each with the parts concerned (the changed parts, or for a poor fit every part the home inherits). `routeFix(home, part, plan, own, refs, planId)` says where a wrong tap on an inherited part goes: `{ to: "plan" }` when no other copy has an `agrees` for the plan part's present hash, else `{ to: "exception", pairs }` with each (this home, other copy) pair listed. `opentown house route FILE --home LABEL --part ID` prints that answer as JSON: the home's plan is the one its reference names. `promoteToPlan(home, own, size, evidence, planId)` turns a home's confirmed entries into plan claims and leaves `agrees` entries (same method, source and day) on the home, with a reference and an unmirrored mirror claim. `opentown house promote FILE --home LABEL --plan ID [--scope S --width M --depth M] [--method M --confidence C --source-key K]` prints `{ plan, own, ref, mirror }` as JSON and writes nothing: set `plans[ID]` and `refs[HOME]` to them, `mirrors[HOME]` to `mirror` and `own` to `own`, and the home composes to the same parts. The size and the evidence come from the options, else from the home's present reference and its plan; one with neither is refused by name (`missing --width`). A plan id already in the file is refused. An unknown home, part or plan exits 1 and says which.

The hash in `{ agrees }` is `partHash` of the plan part as merged in plan space, before mirror and fit, so every copy shares it. An `agrees` counts only from a confirmed own claim. Without a mirror claim a reference counts as an assumed mirror, so inherited parts show as estimated. Whole-building entries (`*/<id>`) are merged once and are in the building frame; `<home>/<id>` entries are in the home's box. Home-box `u` moves into the building frame on front and back.

## Steps, porches and decks

- `steps`: `u` and `w` give the width on the wall, `v` the height of the top (the door's floor), `rise_m` the total drop to the ground. `landing_m` adds a level platform out from the wall. Risers are at most 0.19 m, treads 0.28 m. A `left` or `right` run (as seen from outside facing the wall) goes out, crosses a square landing and turns; under three treads it runs straight. `railing` sides are the hand of someone walking up.
- Steps that would cover a door or garage door on the same wall (a tread above its sill within its width) are not drawn, and `steps_cover_door` is listed. They are never shifted.
- `porch`: `h` is the roof's upper surface at the wall above the porch floor; `posts` stand evenly along the outer edge. Roof forms drawn: `shed`, `flat`, `gable`; any other form leaves the porch without a roof and lists `porch_roof_form_unsupported`. `enclosed` draws a knee wall and glazing instead of a railing.
- `deck`: `h` is the railing's height over the floor; `posts` hold the floor up from the base.

## Windows, shutters and lites

- `lites` is the glass pattern as lites per sash, `6/6` (upper over lower, with a middle rail) or one number (`9`) for one field. Each sash is a grid as square as it gets, wider than high (6 is 3 by 2). Anything else is left undrawn and listed as `window_lites_unreadable`.
- `shutters: true` draws a pair in the `shutter` finish, each half the window's width at most (0.6 m), flat panels, 0.03 m clear of the trim, the window's height. They never reach over another window, a door, a bay, the end of the home's share of the side or a corner. Where both neighbours have shutters the gap is shared. A shutter under 0.12 m wide is not drawn and `shutter_no_room` is listed. A window on a bay gets none.
- Shutters are drawn only for a window whose description says so; nothing is guessed.

## Bays, overhangs, lights, plates and fixtures

- `bay`: `u`, `v`, `w`, `h` give the opening on the wall, `depth_m` how far it stands out. `form` is `square` (a box), `canted` (sides at 45 degrees, narrower where the bay is) or `round` (a bow of six facets). Faces are in the wall finish, the top in the roof finish.
- A `window`, `light`, `number_plate` or `fixture` whose middle lies within a bay's width and height sits on the bay's face: the facet its middle lies on. `w` is metres along the face. A part that crosses a facet corner is refused (`<kind>_spans_corner`). A square bay's side faces have no width along `u` and take no parts.
- `overhang`: the band from `v` up by `h`, `u` to `u + w`, stands `depth_m` out: front, returns, underside (trim finish) and top.
- `light`: a dark housing standing 0.14 m out (less on a narrow part) with a lit lens. `number_plate`: a flat plate with a border, no digits. `fixture`: one box of the part's size, by `type` (`meter`, `service_attach`, `downspout`, `hose`, `wall_mailbox`, `condenser`) giving depth and colour.

## In a release

`estimate()` runs the house steps in this order: heights, front, homes, guessed colours, home boxes (`form.frame`), mirrors (`plan.mirror`), `composeBuilding`, doors, walks. Plans come in as input (`EstimateInput.plans`, with the raw claims on `form.parts`, `form.frame`, `plan.ref` and `plan.mirror` in `house_claims`). `core/src/compose/estimate-house.ts` holds the steps; each output is its own claim with its own method.

- A building nobody has described still gets a `house` and a frame claim: the estimator gives each home on a published building a door and a window per bay per storey on every exposed side no other source describes (`core/src/estimators/parts.ts`), each as an `estimated` entry in the home's own box. A side is described when any part or `side` marker is on it, in the home's own claims, the whole building's, or its plan's (mirrored when the home is). Stacked homes share a box: each takes its storeys and its own ground door. Windows stay under the eave. Buildings outside a published area get nothing. A `house` value another source gives whole (a person saw it) is kept, and its doors feed the walks.
- A box a claim gives wins per home; the estimator fills the other homes from the `homes` spans and `estimate.foundation_m`, and a home at the end of a row shows that end only.
- A plan is drawn as the left-hand half of a pair (party wall on its right, as seen from the street). With a reference and no mirror claim, the estimator writes `plan.mirror` from which side the party wall is on, as `estimated`; a home with no party wall, or one on each side, gets none.
- A building whose records name no home has one, `main`. A home id is its number (and unit), lowercase.
- The composed `house` is written as `derived` (`estimated` when every part is a guess). Each part keeps its own method in `p`. A confirmed part is never turned into an estimate; a plan part is capped at the weaker of its reference and its mirror.
- The front doors of the house give `door.positions` (and so the walks): the wall at the door's middle is found by the same ray the engine casts (`core/src/compose/frame.ts`, held to the engine's by a test), the steps are the `steps` part under the door, or the home's floor height. A home with no door part keeps its estimated door.
- The code fingerprint covers `core/src/compose/*`, the estimators and `contracts/src/house.ts`, so a rule change composes again everywhere.
- Publish adds `quality.house` to the manifest: `buildings` drawn, `described` and `share`, `homes`, `parts` by origin (`own`, `plan`), `issues` by code, and `dropped` (parts refused: `part_on_party_wall`, `invalid_part`). `houseQuality` in `core/src/publish/quality.ts` is the pure function.

## Tapping a part

A tap returns the part under the pixel (`Hit.part`), and the panel shows it before the house: the part's name, one sentence on how it is known, then the house's own address and rows. The sentence is `partSentence` in `engine/src/house/words.ts`, from a part's provenance `p` plus the entry's optional `as_of` and the home's optional `mirror_assumed`:

- own, `observed_photo`: "Checked against a photo, 20 Dec 2026" (the date is left off when the claim has none)
- own, `seen`: "Seen on site"; other own methods use their plain name ("Measured", "Recorded"...)
- from the plan, not estimated: "From the shared plan, not yet checked on this home"
- `estimated`, whoever it came from: "Estimated", or "Estimated: assumed to be the mirror image of its plan" when the home's mirror claim is itself an estimate (`mirror: true`, method `estimated`)
- when the position is known less well than the part: ", position estimated" follows

An estimated part always starts with "Estimated". `as_of` is kept on a part only when its method is `observed_photo` or `seen`.
## Roofs, gables, chimneys and trim

`engine/src/house/roof.ts` holds the main roof as a height function (`roofModel`), built the same way as the shell's roof, so a part that must meet the roof meets the roof that is drawn.

- A `roof` part overrides the estimated form and ridge (`roofOverride`): `along` runs the ridge parallel to the front wall, `across` at right angles to it. The first `roof` part wins; a second is listed as `roof_extra`, and a form the engine does not draw as `roof_form`. `overhang_m` carries the roof planes past every outside wall: eaves drop along the slope, rakes run on along the ridge. With no `roof` part the shell is built as before.
- `cross_gable` is a gabled wing on a wall: `v` is its eave above the first floor (never lower than the main eave), `h` the rise to its ridge, `depth_m` how far it stands out. Its ridge and eave lines run inward until the main roof reaches them, so the valley lies on the roof. A flat roof, or a ridge that never meets the roof, is listed and not drawn. Its `ridge` field is kept; the wing always runs at right angles to its wall.
- `dormer` (`gable` or `shed`) stands where the roof reaches its sill (`v`), and runs back to the roof; `depth_m`, when given, is the furthest it may run back.
- `gable` draws rake boards, cornice returns and a vent on a gable end. `vent` is a louvre on a wall.
- `chimney` stands with its outer face 0.3 m out from the wall, from the ground to the roof's measured top plus `h`: it rises `h` above the ridge. It is the only part that may stand past the measured top; everything else is held to it.
- `trim`: `corner_boards` at every outside (convex) corner of the footprint, on the walls that face the part's side (four trim parts cover a whole building); `frieze` and `water_table` are bands along those walls; `fascia` follows a level roof edge and `rake` a sloping one.
