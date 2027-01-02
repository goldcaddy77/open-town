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
| Walking | mode | none | Walking is how every page opens, so it needs no link; where the walker stands is in the camera. |
| Rowing | mode | none | A boat starts at a start point in the town's data, so the page has no link into it; leaving the boat puts the walker on the shore, and a reload opens walking there. The oar pads are the mode's own controls. |
| The round map | panel | none | It is a small map over the street that shows where the walker is, so it needs no link of its own; a tap on it opens the map view, which has its own (?view=map). |
| Drone | mode | `?go=drone or ?go=drone&camera=<spot>&exact=1` |  |
| Test switch render | test switch | `?render=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch phone | test switch | `?phone=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch showcase | test switch | `?showcase=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch era_level | test switch | `?era_level=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch perfstable | test switch | `?perfstable=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch firstframems | test switch | `?firstframems=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch noworker | test switch | `?noworker=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch stream_over | test switch | `?stream_over=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch stream_reach | test switch | `?stream_reach=…` | A switch for tests and proofs; a link the page writes never carries it. |
| Test switch chrome | test switch | `?chrome=…` | A switch for tests and proofs; a link the page writes never carries it. |

## How the address follows the page

- Opening a card or the sources panel, or switching view, adds a step to the back button; back closes it.
- Walking only replaces the current step, and only after the walker has stood still for a second.
- `?thing=` with no `camera` stands the walker where the thing can be seen, wherever it is in town (the release says where a published building stands, in files read only for such a link); with a camera, the camera wins.
- A thing the page did not load, whether it never existed or is held back, gets one sentence: the same for both.
- An unknown town or area says so and links to the list of towns.
- A link the page writes keeps `time` and `light` and drops the test switches and `perf`.
- `?go=drone` opens the town with the drone in the air at the `camera` in the link, or ready to take off at the usual
  start when there is none. A spot too low or too close to a house is moved up to the drone's set limits,
  and a spot past the area's edge is moved to the nearest road inside it (the flight also stops at the edge). Landing
  takes `go` out of the address. An address without `go` loads none of the drone's code.
- Another way of getting around (`?go=`) adds its entry when it is built. `?year=` opens the time-lapse on that year; leaving the controls drops it.
