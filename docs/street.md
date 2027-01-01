# Where the street is drawn

A recorded road line is a route, not the middle of the pavement. The release draws the pavement where it
most likely is, and says so.

## Where the pavement is

In order, the first source that measures anything wins:

1. A recorded pavement outline (entity kinds in the town setting `street.pavement_outline_kinds`).
2. Recorded pavement edges (`street.pavement_edge_kinds`): the middle between the two.
3. The middle of the land between the property lines on each side. This is an estimate.
4. The line as recorded.

Stations are measured every 5 m across the road. The shift is limited to 3 m, smoothed along the road
(a median of the nearby stations, then an average), and fades to nothing within 15 m of every junction
or crossing, so roads that meet still meet. A station with no parcel on one side, or with land too wide
to be one street's (a side street opens there), measures nothing; the gap is bridged from its
neighbours and fades out over 30 m. Land wider than 2.5 road widths is a parking area or a yard, not the
street's own, and measures nothing. A land measure that puts the pavement more than 3 m from the line is
dropped, not cut to 3 m. A road with nothing measured, or with fewer than 30% of its stations measured by
the land, stays where it was recorded. A recorded outline or edge still wins and is not held to these.

The recorded line stays in the claim. The resolved geometry of a placed road is the drawn line, method
`estimated` (or `derived` from a recorded pavement), with `flags.road_place` carrying the source and the
recorded line. A tap says the road is drawn where the land puts it (an estimate), or where a recorded pavement outline or edge puts it (derived).

## What stands on it

A tree, pole or hydrant (`isStreetThing`) on the drawn pavement, nearer the line than half the road's
width, is moved to the nearest strip beside the curb, keeping its place along the road and a clear 0.4 m
off the pavement. The move is an estimate: `flags.moved_from` keeps the recorded point. A move of more
than 2 m is not guessed: the thing is flagged `left_out`, not published, and listed. One already clear
does not move.

A sidewalk is not a place for a trunk either. A thing standing on a sidewalk (`road.sidewalk_left_m` and
`road.sidewalk_right_m`, left and right of the line's direction, starting at the 0.15 m curb) moves the shortest
way to the strip of ground between curb and sidewalk when the road has one wide enough, else to the lawn side of
the walk, keeping 0.3 m clear of the walk's edge. It is the same estimate with the same `flags.moved_from`, the same
2 m limit and the same left-out list. A thing already clear of pavement and walk does not move. No pack records a
strip yet, so today a thing in a walk goes to the lawn side.

Every pack's things follow the same rule.

## Which poles are utility poles, and a tap on a wire

A pole is a utility pole when `pole.utility` is true, or when `pole.utility` is not stated and its kind says
"utility". It is drawn as the wooden utility pole (crossarms, and a transformer when `pole.transformer` is
true) whatever else its kind says, so "Utility Pole with Street Light" is a utility pole with a lamp: a
utility pole whose kind names a street light gets the lamp when `pole.lamp` is not stated, and a stated
`pole.lamp`, true or false, wins. Only a light pole that is not a utility pole ("Light Pole", "Street Light")
is drawn as a lamp post, and it carries no wires. The wire estimate uses the same rule, and a stated
`pole.utility` still wins there.

A tap on one wire answers for that wire: its title says what it is (a high-voltage line, a service drop to a
house and so on) and its sentence says "Estimated" or "Seen in a photo" from that span's own entry in the
pole's `wire.spans` provenance; a span with no entry of its own follows the key's lead. The panel for a pole
says its crossarm is estimated when `pole.arms` is not stated, and its lamp when the lamp came from the kind.
Where two ring corners are exactly as near the pole, the drop goes to the one with the smaller coordinates.

## What follows the road

Curbs, sidewalks and driveway aprons are drawn from the published line, so they move with it. The front
walks and the walker's street graph are estimated from the drawn line. A finished house model's
`drive.apron_m` is set so the paving runs along the drive to the drawn pavement's edge, whatever length the model
held and whether or not the road moved. A driveway whose paving stops well short of a street keeps its length.

## The release's count

`quality.street` carries `on_pavement` (things in the release that stand on a published pavement),
`on_sidewalk` (those on a published sidewalk), `moved`, `left_out` and `left_out_keys`. After placing, both
counts are zero; a number above zero is the next case to look at. It also carries `unwired` and `unwired_keys`
(see below), and `too_far` with `too_far_keys`: the published houses with no wire because their nearest pole that
carries wires is past `far_max_m` (60 m unless the town sets it; inside `max_m` as ever, up to it a wire is still
estimated from the nearest one).

## Where a wire ends

A service drop from a pole ends on what is drawn. The estimate ends it on the estimated house (the described
house's `service attach` fixture, else the footprint's nearest corner under the eave). When a finished model
(`house.model`) stands in for the house, publishing moves the end to the point of the model's own wall (its steep
triangles; any triangle when it has no wall) nearest the pole's own position at the old end's height, so it lies on a drawn triangle. The yard in the model (fences,
trees, hedges, railings, drives, walks) is never an end, and a wire does not end below 0.5 m. A drop a person
saw is left as it is. A model whose triangles cannot be read (a mesh that is not plain triangles in plain or meshopt-packed buffers)
gives no point: that house
gets no wire and is listed in `quality.street.unwired_keys`.

## What a move leaves behind

The street pass saves `road_place` (on a placed road) and `moved_from` with `by_m` (on a moved tree or pole) as JSON objects in the row's `flags`. They are sent as text and cast with `::text::jsonb`, so the driver does not encode them twice. A row whose `flags` is not an object (the old text form) is replaced by an object when the next resolve writes it, so the quality report, the taps and the finished houses' driveway ends read the moves.
