# The view report

The page can say, in exact numbers, where the viewer stands, which way they look and what each thing on
screen is. Nothing is sent anywhere, nothing new shows on the page, and nothing runs until a call is made.
The shape is checked by `contracts/src/view-report.ts`; the code is `engine/src/view-report.ts`.

All calls live on `window.__opentown`, once `ready` is true. They work in street level and in map mode, and on
real ground. Coordinates are WGS84 degrees; the local frame is metres east and north of the town's origin.
Every field name ends with its unit (`_m` metres, `_deg` degrees, `_px` CSS pixels).

## Calls

| Call | Answer |
| --- | --- |
| `report()` | A `ViewReport` (below), plain JSON. |
| `pick(x, y)` | A `ViewPick` for the screen point (CSS pixels from the canvas's top left). |
| `onPick(listener)` | Calls `listener({ time, pick })` for every tap; returns a function that stops it. A tap does what it always did. |
| `snapshot()` | A `Promise<Blob>` holding a PNG of the current frame. The frame is drawn and read in the same task, so it is never blank and drawing keeps no extra buffer. |
| `highlight(id \| null)` | Outlines one thing by its `id` with a box, or clears the outline with `null`. Returns false for an id that is not drawn now. |

## `report()`

| Field | Unit | Meaning |
| --- | --- | --- |
| `schema` | | Always 1. |
| `place.town` | | The town's slug. |
| `place.area` | | The area's title. |
| `place.lat`, `place.lon` | degrees | The eye's place, rounded to 7 decimals (about 1 cm). |
| `place.east_m`, `place.north_m` | m | The eye's place in the local frame, to 0.1 mm. |
| `place.eye_above_ground_m` | m | Eye height over the ground under it. |
| `place.eye_above_sea_m` | m | Eye height over the town's vertical datum (the frame origin's height plus the eye's local height). |
| `place.heading_deg` | degrees | Compass heading, clockwise from north, 0 up to 360. |
| `place.pitch_deg` | degrees | Up is positive. |
| `place.roll_deg` | degrees | Clockwise is positive. |
| `lens.fov_deg` | degrees | Vertical field of view. |
| `lens.zoom` | ratio | The camera's zoom factor (1 is none). |
| `lens.mode` | | `street` or `map`. |
| `lens.centre` | | The ground point in the middle of the screen, or null when the middle shows sky: `lat`, `lon` (degrees), `distance_m` (m from the eye). |
| `screen.width_px`, `screen.height_px` | px | The canvas's size in CSS pixels. |
| `screen.pixel_ratio` | ratio | Device pixels per CSS pixel the canvas draws at. |
| `screen.orientation` | | `landscape` or `portrait`. |
| `screen.corners.top_left`, `top_right`, `bottom_right`, `bottom_left` | | The ground point under each corner: `lat`, `lon` (degrees), `distance_m` (m); null where the corner shows sky. |
| `loaded.release_commit` | | The id of the release the page shows. |
| `loaded.release_seq` | | The release's sequence number. |
| `loaded.pack_fingerprint` | | 16 hex digits made from the release's packs (name, version, precedence); the same packs give the same value. |
| `loaded.sun.azimuth_deg`, `loaded.sun.elevation_deg` | degrees | Where the sun is: compass bearing clockwise from north, and height over the horizon. |
| `loaded.light` | | `light` or `dark`. |
| `loaded.year` | year | The year a year slider shows, or null when none is set. |
| `things` | | Up to 40 things in view (a `ViewThing`), nearest and most central first. |
| `link` | | The page's own address with this view in it (`camera`, `exact=1`, and `view=map` in map mode). Opening it puts the camera at the same place, heading, pitch and roll. |

### Things in view

A thing is listed when part of it is inside the view and in front of the eye, and at least one of five sample
points inside its box can be seen. A thing wholly behind another is left out; one partly behind another stays
and is marked. Order is by distance to the thing's centre, made larger the further the centre is from the
middle of the screen.

### `ViewThing`

| Field | Unit | Meaning |
| --- | --- | --- |
| `id` | | The thing's stable id. |
| `layer` | | The layer's key. |
| `kind` | | The thing's kind (building, tree, and so on). |
| `title` | | The title the inspect panel shows. |
| `lat`, `lon` | degrees | The middle of the thing's box, 7 decimals. |
| `distance_m` | m | From the eye to the middle of the box. |
| `bearing_deg` | degrees | Compass bearing from the eye to the middle of the box, clockwise from north. |
| `height_m` | m | The box's height. |
| `box.x`, `box.y`, `box.w`, `box.h` | px | The box's outline on the screen from the top left, clipped to the screen. |
| `centre_part` | | The part under the middle of the box (a `ViewPart`), or null when the middle shows something else. |
| `partly_hidden` | | True when something else covers part of it. |
| `facts` | | Up to 8 main facts (a `ViewFact`). |

### `ViewFact`

| Field | Unit | Meaning |
| --- | --- | --- |
| `key`, `label` | | The attribute's key and its label. |
| `value` | `unit` | The value as published. |
| `unit` | | The unit of `value` (`m`, `deg`, `year`), or null. |
| `how` | | How it is known: surveyed, measured, recorded, estimated and so on. |
| `source` | | The title of the source that says so, or null. |

### `ViewPart`

| Field | Meaning |
| --- | --- |
| `id`, `title` | The part's id and name, for example a window or a shutter. |
| `how` | One plain sentence on how the part is known. |
| `estimated` | True when the part is an estimate. |

## `pick(x, y)`

| Field | Unit | Meaning |
| --- | --- | --- |
| `screen.x`, `screen.y` | px | The point asked about. |
| `hit` | | The exact point hit, or null when the point shows only sky. |
| `hit.lat`, `hit.lon` | degrees | 7 decimals. |
| `hit.east_m`, `hit.north_m` | m | The point in the local frame. |
| `hit.height_m` | m | Height over the ground under the point. |
| `hit.elevation_m` | m | Height over the town's vertical datum. |
| `hit.distance_m` | m | From the eye. |
| `thing` | | The thing hit (a `ViewThing`), or null on bare ground and sky. |
| `part` | | The part hit (a `ViewPart`), or null. |
| `ground` | | What bare ground is: `lawn` or `paving` for open ground, and `road`, `sidewalk` or `curb` for a street's surfaces (`thing` is set too for those). Null for any other thing and for sky. |

## `onPick(listener)`

Each call to `listener` is `{ time, pick }`: `time` is the end of the tap as ISO 8601 UTC text, `pick` is the
`ViewPick` at the tap. A tap is a press under 300 ms that moves under 10 px. The listener is added only when
`onPick` is called, and removed when the returned function is called.
