# Finished house models

A building can be drawn from a finished mesh instead of its estimated shape: a house made part by part (with
Pascal's part code, see `docs/pascal-parts.md`, or any tool that writes a GLB) and claimed by a pack under the key
`house.model`. The contract is `contracts/src/model.ts`.

```
pack claim (GLB in base64, place, finishes) --publish--> chunk value + mesh file --loader, viewer--> drawn, tapped
```

- **The mesh** is metres in its own frame: x along the front, y up from the ground, +z out of the front. Each
  material's name is a finish. Meshopt compression and quantized positions are read. It carries no texture.
- **The place** is a longitude, a latitude and the bearing the front faces.
- **The finishes** give each material a colour, a pattern drawn by code (`engine/src/house/model-finishes.ts`), the
  name a tap shows and how it is known. Surfaces behind `seen_from_z` were in no photo: a tap calls them estimated.
- **A drive** down to a garage opens the ground over it. The mesh draws the drive and its walls; the walker goes
  down it, the curb drops for it, and a recorded driveway in the same place is not drawn a second time.
  `apron_m` paves on, level, from the end of the drive to the street.
- **Trees** in the mesh that the town's own list may hold are named by place, so the town's copy is not drawn too.
- **Marks** are the house numbers.

Publishing checks the claim and stops the release, naming the building, when the mesh is not a whole GLB, names a
finish the claim does not describe, stands more than 10 m off the building's outline, or is not a house: within 10 m
of its own origin, on the ground, at least 2 m wide and tall. The mesh becomes a file beside the chunks, so the chunk stays small.

In the browser a model replaces the building's shell, doors, walks and described parts. Its outline still stops the
walker. When a model cannot be loaded or read, the building is drawn from its estimates as before. Houses share one
mesh a pattern, so more houses add triangles but no draw calls: keep a model under about 20,000 triangles.

A model can be made from data: a pack claims a plan and a description instead of a mesh, and publishing writes the
model (see `docs/house-compiler.md`). An approved description replaces a finished file; one that is not approved never does.

Tests: `engine/test/house-data.test.ts`, `core/test/house-made.test.ts`, `engine/test/house-model.test.ts`, `engine/test/loader.test.ts`, `core/test/house-model-db.test.ts`.
