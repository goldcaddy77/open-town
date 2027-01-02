# Links

Every important place in Open Town opens from a link. This page is made from the table in
`site/src/places.ts`; `tests/guards/links.test.ts` prints the page to write when it drifts, and fails
when a panel, dialog, view or mode of the page has neither an address nor a written reason.

An address holds an id and never a house number, a street or a person. Opening one changes no data.

| Place | Kind | Address | Why there is no link |
| --- | --- | --- | --- |
| The list of towns | page | / |  |
| A town, an area | page | /<town>, /<town>/<area> |  |
| A spot and a direction | page | `?camera=<spot>&exact=1` |  |
| The map view | view | `?view=map` |  |
| A building with its card open | card | `?thing=<its id>` |  |
| The sources panel | panel | `?panel=sources` |  |
| A time of day | setting | `?time=now or ?time=<ISO time>` |  |
| A year of the town | setting | `?year=<four-digit year>` |  |
| Night | setting | `?light=dark` |  |
| The speed page | page | `?perf=1` |  |
| Saved places | panel | none | The list is kept on the device only, one per town, and is never in an address. A place that is a house opens with `?thing=` and its view with `?camera=`, as any link does. |
| Settings | panel | none | The menu opens from the last row of the saved places list and its choices are kept on the device only, never in an address. |
| Saved places carried in a link | setting | #places=<the list> | Written by Copy my places and carried after the #, which a browser never sends to a server; opening it offers to add the places. |
| A way of getting around | mode | `?go=<mode>` |  |
| The round map | panel | none | It is a small map over the street that shows where the walker is, so it needs no link of its own; a tap on it opens the map view, which has its own (?view=map). |
| Test switch render | test switch | `?render=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch phone | test switch | `?phone=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch showcase | test switch | `?showcase=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch era_level | test switch | `?era_level=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch perfstable | test switch | `?perfstable=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch firstframems | test switch | `?firstframems=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch noworker | test switch | `?noworker=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch stream_over | test switch | `?stream_over=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch stream_reach | test switch | `?stream_reach=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch sky_color | test switch | `?sky_color=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch chrome | test switch | `?chrome=…` | A switch for tests and proofs; a link the page writes never carries it. |

## How the address follows the page

- Opening a card or the sources panel, or switching view, adds a step to the back button; back closes it.
- Walking only replaces the current step, and only after the walker has stood still for a second.
- `?thing=` with no `camera` opens the town at the building, wherever it is (the release says where a published building stands, in files read only for such a link), and stands the walker on the nearest street in front of it, facing it, once it is in; with a camera, the camera wins.
- A thing the page did not load, whether it never existed or is held back, gets one sentence: the same for both.
- An unknown town or area says so and links to the list of towns.
- A link with its own camera, house, area or map view wins over the saved place the town opens on.
- A link the page writes keeps `time` and `light` and drops the test switches and `perf`.
- `?go=<mode>` opens in that way of getting around when the town lists it and the page has it, and is ignored when not; walking is how every page opens, so the page writes no `go` for it. A boat starts at the nearest start point in the town's data; leaving it puts the walker on the shore. A drone starts at the spot, and at the town's set height above roofs and set distance from house walls when the spot is closer to a house than that, so a link never gets a closer look than flying does; landing puts the walker down and takes `go` out of the address. `?year=` opens the time-lapse on that year (the page has no button for it); leaving the controls drops it.
