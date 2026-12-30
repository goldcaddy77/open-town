# garage_door

A `garage_door` whose sill is below the base also draws the foundation wall down to the sill: beside each jamb (0.6 m, less where the wall jogs) and over the door. The `garage-cut` scene (`engine/src/scenes/garage-cut.ts`, test `engine/test/garage-cut.test.ts`) puts one on an invented house with its sloping drive.

A garage door under the house has a negative `v`. Steps are not drawn over it; see [steps](steps.md).
