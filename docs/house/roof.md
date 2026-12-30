# roof

`engine/src/house/roof.ts` holds the main roof as a height function (`roofModel`), built the same way as the shell's roof, so a part that must meet the roof meets the roof that is drawn.

- A `roof` part overrides the estimated form and ridge (`roofOverride`): `along` runs the ridge parallel to the front wall, `across` at right angles to it. The first `roof` part wins; a second is listed as `roof_extra`, and a form the engine does not draw as `roof_form`. `overhang_m` carries the roof planes past every outside wall: eaves drop along the slope, rakes run on along the ridge. With no `roof` part the shell is built as before.
