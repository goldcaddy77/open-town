# Pascal's part code

Walls with openings, windows, doors, roofs, fences, trees and hedges are drawn by code copied from
[Pascal](https://github.com/pascalorg/editor), an MIT-licensed 3D building editor. The builder we use
is in Pascal's source but not in its npm release, so the copy lives here and a normal install needs
nothing from GitHub.

## Use it

The only way in is `buildPascal` in `engine/src/compiler/pascal.ts`. It needs no browser.

```ts
import { buildPascal } from "../src/compiler/pascal";

const { pos, out, part, parts } = buildPascal([
  { type: "level", id: "level_1", height: 2.7 },
  { type: "wall", id: "wall_1", parentId: "level_1", start: [0, 0], end: [6, 0],
    slots: { a: "scene:wall", b: "scene:wall", edge: "scene:wall" } },
  { type: "window", id: "window_1", parentId: "wall_1", position: [3, 1.5, 0], width: 1.2, height: 1.4,
    slots: { frame: "scene:trim", glass: "scene:glass" } },
]);
```

- Units are metres, y is up. Angles are radians, except a roof's `pitch`, in degrees.
- A node needs its `type`, an `id` that starts with its kind, and whatever Pascal's schema has no
  default for. The schemas are in `engine/pascal/core/schema/nodes/`, one file a kind.
- `parentId` says what a node stands on: a window or door on a wall, a wall on a level, a roof-segment
  on a roof, and a chimney, dormer, skylight or gutter on a roof-segment. Its `position` is measured from there: for
  an opening, along the wall, then up to the opening's centre.
- `pos` has 9 numbers a triangle, `out` the direction it faces, `part` an index into `parts`. A part is
  one surface of one node: `{ node, kind, slot, finish }`.
- `finish` is the name the node's `slots` gave that surface (`"scene:trim"` comes back as `"trim"`), or
  null when nobody named one. Refuse null to catch an unpainted surface.
- A roof draws its plain segments as one shell, so their triangles carry the roof's id. A segment given a
  finish of its own (such as `fasciaMaterialPreset`) is drawn apart, under its own id. Paint a roof with
  `topMaterialPreset`, `edgeMaterialPreset`, `wallMaterialPreset` and `heelMaterialPreset`, also written
  `"scene:name"`. The heel is the strip between the wall and the eaves; left out, it takes the finish of the
  wall below when Pascal finds one there.
- A stair draws its segments too, under the stair's id, as slots named
  `<segment id>:treads` and `<segment id>:body`; paint those with `treads` and `body` on the stair or segment.
- Trees and hedges are drawn full. Pass `{ plants: "far" }` for the light version.
- What cannot be drawn as asked throws, naming the node: a kind with no part code, an unknown field, a
  missing or wrong parent, a repeated id, an opening that misses its wall, a part with nothing to draw.
- `visible: false` leaves a node out as if it were not there: a hidden window leaves no hole.
- Shutters go on the wall's `a` face unless the window says `side: "back"`.
- Pascal does not lift things onto a raised slab: a column on a slab needs the slab's height in its `position`.

To feed a sink that takes one triangle at a time, call `begin` once per entry of `parts`, then `tri`
once per triangle with its three corners, its `out`, and its part's finish.

| Kind | Slots |
| --- | --- |
| wall | `a` and `b` (its two faces), `edge` |
| window | `frame`, `glass`, `sill`, `shutters` |
| door | `panel`, `frame`, `glass`, `hardware`, `reveal` |
| fence, fence-gate, fence-opening | `posts`, `infill`, `base`, `rail` |
| tree, hedge | `bark` (tree only), `foliage` |
| block | `body`, or the slot each face names |

Print `parts` for the slots of any other kind, or of a style not listed.

## What is in the copy

`engine/pascal/` holds only the declarations `buildPascal` reaches, in Pascal's own words. The commit is
in `engine/pascal/PINNED.json` and the licences are beside the code. There is no React, no editor and no
picture or model. `engine/pascal/stand-ins.ts` is ours: it fills in for the live editor state (always
empty here) and for kinds left out, such as cabinets, ducts and roof vents.

Never edit a copied file. To make the copy again:

```sh
bun scripts/copy-pascal.ts                 # the pinned commit; no change means the copy is true
bun scripts/copy-pascal.ts <full sha>      # move to another commit
```

The script stops if new code reaches React or the editor's store, or if `stand-ins.ts` lacks a name. To
let another kind in, take its folder out of `STAND_INS` in the script and add its schema to `ENTRY`, then
add it to `DRAWN` in `pascal.ts`; `engine/test/pascal.test.ts` fails until the new kind is tested.

Shapes come out the same as Pascal's own at the pinned commit, except the last digits of some curved
parts (door handles, gutters, columns), which differ because this repo is on an older three.js.
