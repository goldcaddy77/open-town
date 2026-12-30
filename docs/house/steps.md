# steps

- `steps`: `u` and `w` give the width on the wall, `v` the height of the top (the door's floor), `rise_m` the total drop to the ground. `landing_m` adds a level platform out from the wall. Risers are at most 0.19 m, treads 0.28 m. A `left` or `right` run (as seen from outside facing the wall) goes out, crosses a square landing and turns; under three treads it runs straight. `railing` sides are the hand of someone walking up.
- Steps that would cover a door or garage door on the same wall (a tread above its sill within its width) are not drawn, and `steps_cover_door` is listed. They are never shifted.
