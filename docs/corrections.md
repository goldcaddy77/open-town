# Saying one thing in the town is not as the town has it

A pack can say that one tree, pole, fence, driveway, hydrant, sign or any other drawn point or line is not there,
stands somewhere else, or has another size or finish, and can put a new one in. The claims are applied when the town is
published (`core/src/publish/corrections.ts`). A newer version of the same pack that leaves a claim out puts the
town back, because the older version's claims no longer count. A town with no such claims publishes the same files.

## The claims

All are on the entity of the thing, none are shown on a tap.

| Key | Value | What it does |
| --- | --- | --- |
| `thing.present` | true or false | False: not drawn, no shadow, not in the far background, nothing hangs from it. A wire to a pole that is gone is taken out of the other poles. True undoes an earlier false. |
| `thing.offset_m` | `[east, north]` in metres | Moves it from where the town has it. A thing moved this way is never moved again by the step that clears roads. |
| `thing.bearing_deg` | degrees | The way a pole, hydrant or sign faces; for a fence line, the way its run heads, turned about its middle. A tree has no way it faces. |
| `thing.height_m`, `thing.width_m` | metres above zero | Height; a tree's crown spread. |
| `thing.kind`, `thing.species`, `thing.color`, `thing.material` | a word | Take the place of what the town had, where the thing's recipe draws that: a tree's habit and species, a fence's kind and finish, a pole's kind and material (wood, steel or concrete), a driveway's kind (`flat` or `cut`). A hydrant, mailbox or sign is drawn from its kit and takes only height and bearing. |
| `thing.added` | on an entity of kind `thing`: `{kind, at: [lon, lat]}` or, for a fence, `{kind: "fence", line: [[lon, lat], ...]}` | Puts one `tree`, `bush`, `hydrant`, `mailbox`, `sign` or `fence` at a place, drawn by the town's layer for that kind; a hydrant, mailbox, sign or fence the town has no layer for is drawn with the engine's own kit, in a layer made for it (`added-hydrant`, and so on) that exists only while one is put in. A bush is a small round crown. |

A value a recipe cannot draw (a colour on a tree, a kind that is not one of the recipe's kinds) is listed in the
release under `quality.things.problems`, naming the key, and is logged. The rest of the claims are still applied.

A building is never moved or resized this way. It is marked gone by its own key, `building.standing`.

## Who wins

The normal pack order. Of two claims of one pack on one key of one thing, the one listed last wins (the earlier is not written). Where
records were joined as one tree, removing it removes both; a joined record a pack placed by hand is left alone and
stays where it was put. A wire follows a pole that was moved, and a wire to a pole that is gone is taken out, also
when that pole stands outside the published area.

## The list

`bun run opentown things --town SLUG` prints a JSON array of the town's things inside the published area, those marked
gone included: `id` (the id a tap on the thing gives, `window.__opentown.pick()`), `stable_key`, `kind`, `x` and `y` in
metres from the town's origin, and where known `bearing_deg`, `height_m`, `spread_m`, `width_m`, `species`, `color`,
`material` and `present`. Values are those the release draws, claims over the town's. It only reads.
