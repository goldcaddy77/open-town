# street-keys (was core-street)

The tree attribute keys and the `tree.habit_table` setting (species word to habit, empty here). A
town's tree pack fills in the table; any single tree can override `tree.habit` or any size key with
a stronger claim.

The driveway attribute keys: `driveway.kind` (`flat` or `cut`), `driveway.garage_drop_m` and
`driveway.home`. A town pack declares a layer of entity kind `driveway` with the `surface` recipe.
A flat driveway is paving; a `cut` one lowers the ground (see `docs/ground.md`). A road's curb
drops only across the driveway's width where the outline crosses it. A `cut` driveway with no
recorded drop, or an outline that is not convex, is drawn flat.
