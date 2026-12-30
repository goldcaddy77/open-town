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
- Pascal's trees are drawn at its light detail (the full ones are about 10,000 triangles each, more than a near
  house may have), and a far stand-in of two boxes takes over in the far tier.

## What a plan can say

A plan names every part it wants, and `readPlan` refuses a key or a finish it does not know (the objects are
closed). Beyond blocks, openings, porches, a fence and trees it can say:

- finishes by storey and gable end (`base`, `upper`, `gable`: `wall`, `wall2`, `stone`, `block`), corner and eave trim;
- windows with a grid of lights, casings and shutters (louvred, panel, board and batten); doors with raised panels
  and casings; fixtures (a lamp, a louvred vent); cross gables (`cross_gables`: a gable on a gable);
- steps with treads and a rail that follows them, walks, a garage under the house (`garages`: the door in a wall below
  the ground, the sloping drive, a retaining wall each side), picket fences with gates, hedges and round shrubs.

A description gives each finish a colour and a `pattern` (`clapboard`, `shake`, `shingle`, `louver`, `fieldstone`,
`block`, `paver`, `asphalt` ...). Detail a plan cannot say yet is added to this format, never dropped.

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
