# House compiler

A house is made from two small files and nothing else: a **plan** (the shape houses share: blocks with
storeys and a roof, openings per wall, porches, yard pieces) and a **description** (one house on that plan:
colours, storey height, roof pitch). Both are checked when read (`engine/src/compiler/plan.ts`).
A new shape is a new plan as data. `tests/fixtures/houses/` holds two invented ones: a two storey cottage with
a porch, fence and tree, and an L shaped house with a flat roofed wing and a garage (not a two family house).

```
plan + description --houseNodes----> Pascal nodes (level, wall, window, door, roof, block, fence, tree ...)
                   --buildPascal----> triangles, each with a finish and a part (one call a house)
                   --compileHouse---> mesh with baked darkening, parts saying which tiers show them
                   --packHouse------> near, middle, far, farthest
```

Every surface is a Pascal node drawn by `buildPascal` (`engine/src/compiler/pascal.ts`, which calls Pascal's
`createBuiltinGeometryBuilder`, pinned in `engine/pascal/PINNED.json`; see `docs/pascal-parts.md`). The compiler
writes nodes and gives each finish as `scene:<finish>`; it draws no box or quad of its own. `buildPascal` throws,
naming the node, on anything it cannot draw, and the compiler lets it.

- Every triangle gets its finish and part when it is made (`mesh.ts`). `assertFinished` and `packHouse` fail the
  build when any triangle has none.
- A part carries the last tier it is drawn in; the packer keeps a part in every tier up to that one.
  Near must stay under 20,000 triangles and far under 600, or the build fails.
- Soft darkening is baked per vertex: at the ground, under eaves, in porches.
- Same inputs, same bytes: no clock, no random, millimetre rounding.
- No bundled texture or model is used: a finish is a colour from the description, and (when the description names
  one) a pattern the page draws by code, from `engine/src/house/model-finishes.ts`.
- A tree is Pascal's trunk and branches at its light detail, with a crown the compiler draws itself
  (`engine/src/compiler/plants.ts`): about 44 overlapping balls of leaves (80 triangles each, so about 3,500) heaped
  through an ellipsoid as wide as the plan's tree (0.56 of its height) that stands from a third of the way up to
  the top. The balls give it a bumpy, leafy outline; no edge is longer than a tenth of the tree's height, so it has
  no big gaps and no spikes. A far stand-in of two boxes takes over in the far tier.
- A shrub of half a metre or more is a low round mound of the same leaves: a ring of seven balls round a taller
  one, on the ground and about a third of its width high, about 500 triangles, so its edge is uneven and it reads
  as a loose plant and not a box. A smaller one is a tuft of two crossed wedges. A hedge stays a clipped Pascal
  hedge. Both take their shape from the plant's id, so the same plan is the same bytes; the leaf colours come from
  the description.

## What a plan can say

A plan names every part it wants, and `readPlan` refuses a key or a finish it does not know (the objects are
closed). Beyond blocks, openings, porches, a fence and trees it can say:

- finishes by storey and gable end (`base`, `upper`, `gable`: `wall`, `wall2`, `stone`, `block`), corner and eave trim;
- windows with a grid of lights, casings and shutters (louvred, panel, board and batten); doors with raised panels
  and casings; fixtures (a lamp, a louvred vent); cross gables (`cross_gables`: a gable on a gable);
- steps with treads and a rail that follows them, walks, a garage under the house (`garages`: the door in a wall below
  the ground, the sloping drive, a retaining wall each side), picket fences with gates, hedges and round shrubs.

- a second door paint (`finish: door2`) and glass in a door's leaf (`half`, `full`), so two homes in one building may
  have different doors; dormers (gable, shed or hip, with their windows) and chimneys; a hip roof; a level landing
  before the steps; a porch without a railing; the place of each house number (the description gives its text).
- a house raised over its garage: `floor_m` up to 2.5 m, garage doors that rise above the ground as far as the first
  floor, several `doors` on one drive (each its own size and paint, `garage2`), and a pent roof over them (`pents`);
- a porch with a gable or a slope for a roof (`roof`), a lattice under it (`under`) and its opening on any edge
  (`entry`); steps that begin at the porch's edge (`start`) and may go down along the wall (`toward`);
- a window outside the storeys (`wall_windows`: an attic's in the gable end, a basement's in the foundation) and stone
  or block walls standing in the yard (`yard_walls`), which step down by courses between two heights; a row of small
  lights in a garage door (`lights`) or at the top of a door (`glass: top`); planting beds (a walk with `finish:
  bed`); a house number out on a porch's post (`out`); twin windows with a post between them (`units`), a shutter's
  own width (`shutter_w`), balusters on steps, gutters, siding that starts below the first floor (`siding_from_m`),
  the wall round garage doors (`face`), a chain-link fence, mailboxes, meters and air conditioners (`fixtures`), and a
  second leaf colour (`leaf2`). `tests/fixtures/houses/plan-raised-cottage.json` uses all of these.
- the walls beside a garage's drive can step down by courses (`garages`: `wall_h_m` at the house and `wall_h_end_m` at the
  end of the slope, each 0.1 to 3 m over the street), carry a cap in its own finish on every step (`wall_cap`: `trim`,
  `foundation`, `stone` or `block`) and run level on past the slope (`wall_run_m`, 0 to 20 m); the stepping is the
  code a yard wall uses. A fence can run on past each end of its side (`yard.fence`: `run_start_m` and `run_end_m`, 0
  to 30 m; a side runs left to right as seen from outside, so the start is the front end on a right side and the back
  end on a left side). Every one is optional: without them a drive wall is one level wall
  that ends with the drive and a fence is as long as its side. `tests/fixtures/houses/plan-drive-walls.json` uses
  each of them.

- the small things people see on a real house, each optional and drawn in the near version only:
  `downspouts` (a pipe from the gutter to the ground at `at` along a side, `at` 0 or 1 being a corner, with `run_m`, 0 to
  6 m, of pipe lying on the ground at its foot), `roof_vents` (a thin pipe through a roof slope at `x`, `z` in the plan's
  frame, `h_m` above the roof, up to 2 m), `services` (the electric service: a conduit on a side wall from `from_m` above
  the ground, 0.3 to 3 m, up past the eave; the wire to the pole is the town's and is not drawn), `path_lights` (a low
  light in the yard at `x`, `z`, `h_m` tall, 0.2 to 1.5 m; it has no glow at night yet) and `drains` (a round metal grate
  lying in a garage's sunken drive: `garage`, `at` across the drive, `out_m` from the house, `r_m` its radius, 0.1 to
  0.6 m). A vent pipe off a sloping roof, a drain whose garage is not in the plan or that runs off its drive, are
  refused with an error that names the part. `tests/fixtures/houses/plan-small-parts.json` uses all five.

A description also says what nobody saw: `estimated` names finishes a tap must call estimated, and `seen_from_z`
marks every surface behind it as in no photo.

A description gives each finish a colour and a `pattern` (`clapboard`, `shake`, `shingle`, `louver`, `fieldstone`,
`block`, `brick`, `paver`, `asphalt` ...). Detail a plan cannot say yet is added to this format, never dropped.

`bun core/scripts/check-made-pack.ts PACK_DIR` reads a pack the way publishing does and compiles every house in it as if
it were approved, with no town and no database: a tool that writes packs runs it before anyone sees one.

Nothing is dropped without an error: after drawing, `assertDrawn` (`compile.ts`) fails the build, naming the item,
when a part the plan asks for has no triangle, when a finish it asks for is worn by none, or when a pattern is given
to a finish nothing wears. `tests/fixtures/houses/plan-duplex.json` is an invented two family house that uses all of it.

## A finished house from data

`compileModel` (`engine/src/compiler/model.ts`) writes the near version of a made house in the `house.model` form
(`contracts/src/model.ts`): one GLB, a material a finish, with each finish's colour, pattern and tap title, the drive
of a garage and the trees. The page keeps one way to draw a real house. The soft darkening baked into the tier files is
not in a model: the page lights it. Same input, same bytes.

A pack claims `house.plan` and `house.description` (`contracts/src/house.ts`, `HouseMade`: the description, where it
stands, and `approved`). Publishing (`core/src/publish/made.ts`) takes a building's house in this order:

1. a description the pack has marked approved (it replaces a finished file only after a side by side shows no loss),
2. the finished file (`house.model`), which stays the top choice until then,
3. today's estimate.

A description that is not approved is checked when read and set aside: it never replaces a finished file and is not
drawn. Neither the plan nor the description reaches the release.

A house with two pitched roofs can go over the far tier's 600 triangles. That limit is for tier files (`packHouse`);
a finished model from a pack has only the near version, so it is not held to it.

A plan that uses none of the newer values compiles to the same bytes as before they were added, but for a shrub under
half a metre, now a low tuft, a shrub of half a metre or more and a tree (their leaves are redrawn), and the manifest beside the tier files, which lists every finish there is.

## Seen, packed, drawn

- The packer keeps only what a walker can see (`vis.ts`): each tier's triangles are drawn into a depth buffer from
  standing spots round the house, and a triangle no spot sees (a wall buried where two blocks meet) is dropped.
  A small triangle (under 0.1 square metres) that misses every pixel centre is kept when it stands in front of what the pixel shows (or of the sky), so mullions, handles and balusters are not lost. It needs no knowledge of the plan.
- `read.ts` decodes the `OTH1` files, builds one three.js mesh a finish (colour times the baked darkening), and
  `HouseLod` shows the version for the walker's distance: near 0 to 22 m, middle to 55 m, far to 140 m, farthest past that.
- `scripts/make-showcase.ts` packs the invented houses into the built site. `/testville?showcase=1` stands them
  on the invented town, each in its near and far version, with the town's own houses beyond for comparison;
  `light=dark` is the same scene at night. Pictures: `tests/e2e/houses.test.ts`.
- The viewer's shadow frustum follows a walker (80 m across, moved in whole texels, redrawn at most four times a second), so shadows stay sharp along a
  long street. Proof renders keep the fixed area-wide one.

## Tiers

A part is drawn from its `from` tier to its `until` tier. The wall, with its windows and doors cut out, is near and
middle; the far tier has a plain shell for each block with each opening laid on it as a thin box (a cut wall costs
about 30 triangles an opening). Roof slopes, a flat roof's edge board, porch posts, fence posts and the light tree
stay in far; the far roof is its own twin with no overhang, so no board stands off the deck, while the full roof with its fascia and rake boards stops at middle; railings, fence rails and the full tree stop at middle; balusters, sills,
door handles and hinges stop at near. The farthest version is one solid block a house block, from the footprint
and the roof.

## Code this replaces

The page draws these files and the compiler draws every house part through Pascal's builder, so this part code is
replaced for described houses (and nothing in it is deleted by this change):

- every module in `engine/src/house/parts/`: anchor, bay, box, card, chimney, cross_gable, door, dormer, edges,
  fixture, gable, gabled, garage-door, light, number-plate, overhang, place, porch, roof, shutters, solid,
  steps, trim, vent, wall, window, and the `index.ts` table and `types.ts`
- in `engine/src/house/`: `build.ts` (described house to triangles), `described.ts`, `frame.ts`, `mesh.ts`,
  `roof.ts`, and `words.ts`
- `engine/src/house/materials.ts` (finishes are the palette in the packed manifest)
- the tree and fence drawing in `engine/src/recipes/tree.ts` and `engine/src/recipes/barrier.ts` for described houses

The bespoke box-and-quad drawing the first version of `engine/src/compiler/compile.ts` held (its own walls,
siding strips, roofs, openings, porch, fence and tree drawing) is gone: it was deleted when Pascal's code was
added to the repo.

## Making and drawing one house by itself

`bun engine/scripts/make-house.ts PLAN.json MADE.json OUT.json` checks a plan and a `house.description` and writes the
finished `house.model`; `--schema` prints both formats as JSON Schema, and
`--formats` prints them with their comments, which a model needs to know what each value means.

`bun engine/scripts/house-shot.ts MODEL.json SHOTS.json OUT_DIR` draws a finished house model from given spots with the
town's own model reader and materials, plain ground and daylight, no town and no database. `CHROME_PATH` names a Chrome.
