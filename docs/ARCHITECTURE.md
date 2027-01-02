# Open Town architecture

Open Town is a hosted, database-backed, walkable 3D model of a town, built from public data. One
app serves many towns, one address per town. It began as a fork of
[Open Cambridge](https://github.com/burhanazeem/open-cambridge) (see `NOTICE.md`) and keeps that
project's renderer modules, but none of its city-specific code paths.

Three rules hold everywhere:

1. **Nothing about a town lives in code.** Town, streets, projection, units, defaults, palettes,
   coverage areas and special cases are rows in the database, loaded from data packs. A guard test
   fails if code names any town, street or coordinate (`tests/guards/no-place-names.test.ts`), and
   an invented town on the other side of the world runs the whole pipeline in CI.
2. **Claims are append-only.** Every value and every outline is a claim owned by an immutable pack
   version. Nothing is edited or deleted; withdrawing a pack version and resolving again restores
   the earlier state exactly.
3. **Estimates are labelled.** What no source gives (roof shape, wall material, colours, windows)
   is filled by generic rules, stored as claims with method `estimated`, and shown as estimated.
   No owner names, mailing addresses or editor usernames are ever fetched.

## Words

| Term | Meaning |
| --- | --- |
| Town | One municipality: slug, boundary, local frame. |
| Entity | One placed thing: a building, road segment, address point, parcel, tree, pole. |
| Layer | A set of entities of one kind from one source, with field mappings and a render recipe. |
| Claim | One statement about one entity: key, value, how it is known, source, pack version. Outlines are claims too. |
| Pack | A versioned folder with one `pack.json`. Kinds: `core`, `town`, `layer`, `building-set`, `corrections`, `contribution`, `area`. Data only. |
| Feature | Code: a mode (walk, later bike), a panel. One folder under `features/`. |
| Recipe | Code: how a layer looks (`building`, `ribbon`, `prop`, `pole`, `tree`, `barrier`, `surface`, `line`). A layer may add `render.look`, a finish the recipe draws with (`water`). |
| Connector | Code: how a source is read (`arcgis-featureserver`, `geojson-file`, `property-cards`). |
| Resolve | The pure function from active pack versions to one winning claim per entity and key. |
| Release | An immutable, numbered, published snapshot of one town. |

## Layout

```
contracts/   Zod schemas, the single source for every contract: pack, release, chunk, camera, vocabularies, units, frame
core/        database schema and migrations, connectors, install, ingest, resolve, estimators, publish, store, CLI
engine/      the renderer: loader, recipes, viewer, input, inspect, sun
engine/oc/   modules carried from Open Cambridge with their history and tests (JavaScript, engine units)
engine/pascal/ Pascal's part code (walls, openings, roofs, fences, plants), copied from one pinned commit; see docs/pascal-parts.md
engine/src/house/model.ts  a finished mesh drawn in place of a building's estimated shape; see docs/house-models.md
features/    code features, one folder each (walk, row, paddle, drone, minimap)
packs/       data packs, one folder each (core, and one town's packs)
site/        the static shell (Vite) and build-site
tests/       guards, the invented test town, end-to-end and golden-image tests
```

## Data packs

A pack is a folder with `pack.json` (schema: `contracts/src/pack.ts`). A data layer is a source, a
field mapping and a recipe name. Adding one needs no code as long as an existing connector reads
the source and an existing recipe draws it; a new protocol or a new look is a connector or a recipe,
written once and reused.

```json
{
  "name": "example-benches",
  "version": "1.0.0",
  "kind": "layer",
  "title": "Benches",
  "applies_to": { "towns": "*" },
  "licenses": [{ "id": "example-open", "name": "Example open data", "redistribution": "allowed" }],
  "sources": [
    { "key": "benches", "connector": "geojson-file", "path": "data/benches.geojson",
      "publisher": "Example Parks", "license": "example-open", "attribution": "Example Parks" }
  ],
  "attributes": [{ "key": "bench.seats", "type": "integer", "label": "Seats" }],
  "layers": [
    {
      "key": "benches", "entity_kind": "bench", "geometry": "point", "from": "benches", "id": "bench_no",
      "fields": { "bench.seats": { "from": "seats" } },
      "method": "recorded",
      "render": { "recipe": "prop", "model": "kit:bench" },
      "inspect": { "title": "Bench", "rows": ["bench.seats"] }
    }
  ]
}
```

- **Field allowlist by construction.** A connector requests only the fields a layer maps (plus its
  id and filter fields). Source fields that look personal or free-text (owner, mail, editor,
  notes, comments) are refused at install. Every mapped key must be registered as an attribute.
- **Units at the boundary.** A field declares its source unit (`"unit": "us_ft"`); ingest converts
  to metres. Published contracts are metres and WGS84.
- **Field methods.** A field may say how it is known when that differs from its layer
  (`"method": "reported"`): a buildings layer measures heights but only repeats an address.
- **Links and derive rules.** Entities link when they share an attribute value (`match`), many to
  many, or when one's outline holds the other (`contains`: the address points inside a building).
  A derive rule copies a value across links with `unanimous_or_disputed` (two condo records that
  disagree produce `confidence: disputed`, not a silent pick) or `join_distinct` (two address
  points in one building read `43-45 ELM ST`) or `sole` (the value of the one linked record, nothing
  when two or more are linked: a card describes one home, so a building of several homes does not
  take it as its own). By default a copy is `derived` and only fills a gap;
  with `"strength": "source"` it keeps the method of what it copies and competes under the usual
  ranking, which is how an address point's recorded label beats the label a buildings layer only
  reports. A joined label for a corner building (points on two streets) uses only the points on the
  street it faces, the nearest road's name, when any are there.
- **Towns.** A town pack names its boundary source, its working projection (metric, for database
  distance work), its vertical datum, the packs it includes with their precedence, settings that
  override the core defaults, and the features it enables.
- **Areas.** What gets published is a coverage area: a declarative selector over resolved
  attributes, grown by a buffer. An area may live in a separate `area` pack, kept outside the
  repository and found through `OPENTOWN_PACK_DIRS`, so a deployment can choose what to publish
  without publishing that choice. Areas can be unlisted: they open by link but are not on the town
  list. An area may instead be cut at the town's own boundary (`edge: town_line`). Property cards are
  read only for areas that say `read_cards: true`; the default is no, so a wider area never adds a home to
  the card list.
  A town-line area names its own start place (`start_camera`) in the pack: publish refuses one without,
  so a town-wide walk never opens on the longest street. An area added after another never changes the
  files the earlier one publishes: what it adds to a grid cell the earlier one holds goes to a chunk of its
  own (`cell@slug`), and a road it carries further is joined to the first cut by entity in the tile pyramid.
- **The rough file** (LOD 2) carries each building's roof shape and ridge direction, wall and roof colour,
  the road heights over the land, and level water, in the facade bytes the format already has
  (`contracts/src/look.ts`). A colour nobody knows is the town palette's pick for that building, the same
  at every distance, and carries the guess mark. Publish prints the rough files' size, raw and compressed.
- **The count check.** For every kind a release draws, publish prints the source count, the published
  count, and a reason for each one left out (hidden, joined to another, in a road, source not
  redistributable, gone, past the edge), and counts any it keeps past the edge for a service drop.
  Anything with no reason is counted as unexplained, and a release with any shows "DOES NOT ADD UP".

## Database

Postgres with PostGIS, one database per deployment. Schema: `core/src/db/schema.ts`; migrations are
generated, applied by content hash, and never edited (`core/drizzle/`). Closed value sets are code
constants checked on write, never database enums.

The main tables: `packs`, `pack_versions` (immutable; status `installed`, `active` or `revoked`),
`towns`, `town_packs` (precedence), `town_settings`, `town_features`, `coverage_areas`, `sources`
(with a mandatory field allowlist), `attribute_defs` (type, unit, `contributable`, `public`),
`layers`, `entities`, `claims` and `geometry_claims` (append-only, enforced by triggers),
`entity_links`, `resolution_pins`, `entity_restrictions`, `resolve_runs`, `resolved`,
`resolved_geometry`, `releases`, `release_packs`, `ingest_runs`, and `evidence` (empty until photo
contributions arrive).

### Property cards

The `property-cards` connector reads a town's public per-home cards (two pages each) for the accounts
listed in the pack's accounts file: a point inside each building, written by
`opentown card-accounts` from the published areas, so only published homes are ever read. The list
shows which area a deployment publishes, so it is kept in a private pack outside this repository
(its own name, its own copy of the source and layer, `applies_to` naming the town, found through
`OPENTOWN_PACK_DIRS`), and `card-accounts` refuses to write inside the checkout. It keeps a
fixed list of building fields (colour, siding, frame, story height, roof structure and cover, foundation,
living units, basement garages). Owner, sale, value and mailing fields are never looked for, so they
reach no table, cache file or log; the card's photo and sketch are never requested. One request every
few seconds (`OPENTOWN_CARD_DELAY_MS`); a card is fetched once and kept on disk
(`OPENTOWN_CARD_CACHE_DIR`), so a rerun makes no requests. A page lists each field as a label and a
value; `N/A` and an empty value are missing, never stored as a word. A page with none of the known
labels is not cached and fails the ingest; a card with nothing filled in is not cached either. Cards become `card` entities whose
outline is that point; `derive` rules with `"strength": "source"` copy their values to the building
that contains the point as `recorded` claims, so they replace the estimates by rank alone, and a
home that disagrees with its neighbour in the building shows as disputed. A card describes one home:
its story height, living units and basement garages land on the card (`home.storeys`,
`home.living_units`, `home.garages`) and a building takes them with the `sole` rule, so a building
with two cards keeps its estimate. The card has no roof colour, which stays an estimate. The pack's
`map` turns the town's colour and siding words into a small muted palette (matched in any case); the town's own
word is kept beside it (`wall.color_word`, `wall.siding_word`), and a tapped house shows the town's
word. A field a card does not give is not written and is listed
in the sync log and the ingest counts (`missing_basement_garages`); nothing is guessed.

### Resolve

For each entity and key, one order decides everywhere (`compareEvidence` in `contracts/src/vocab.ts`;
the SQL reads the same ladder through `strengthSql`): a pin (set by hand) wins; else the strongest
method (`surveyed`, `measured`, `observed_photo` and `seen` as equals, `recorded`, `reported`,
`derived`, `estimated`); inside one strength, dated before undated, the newest `as_of`, the higher pack
precedence, then the value and the claim id. An estimate in a high-precedence pack can never beat a
measurement in a lower one, and a newer record of the same kind beats an older one whatever its pack
rank. Equally strong, equally dated and equally ranked claims that disagree mark the winner `disputed`.
Outlines, facts, the matcher, house parts and the correction review all use it.

The rules beside it are pure (`core/src/resolve/currency.ts`) and resolve applies them (`weigh.ts`):

- **Era.** An observation of strength `surveyed` to `recorded` made wholly before the present house was built
  (a year or a season counts as its last day; the build year itself is not before it; an outbuilding is never
  affected) stays, flagged `possibly_outdated`, until the house is named in the town setting
  `era.reviewed_houses` (stable keys, or `"*"`), because a town's build year can be a renovation's. Once named,
  it ranks below what came after, and stays, flagged, when it is the only one. The same rule re-ranks outlines in
  `currencyCheck`. `opentown flagged` prints the list and marks houses that carry a hand-set fact.
- **Doubt.** A newer, weaker fact that disagrees with the current one, or an undated one whose value changed at
  the source since, flags it `possibly_outdated` with the newer value in `resolved.flags`; publish carries it as
  `_f.doubts` and the tap view says it.
- **One source.** Base, eave and top height, and the parts of an address, come from the strongest source that
  has every part any source has, chosen among claims that are not estimates (an estimate fills only a part no
  source gives). Once a house is reviewed, a source made before it was built gives way only whole: to one later,
  dated, non-estimated source that covers every part it gives; otherwise its set stays together, flagged. A part
  set by hand overrides only that part. A standing correction replaces only its own part, when its stated
  method is at least as strong as the claim it replaces (between equal strengths an undated or older one does not
  replace a dated claim; on a reviewed house one made before the build goes with the old house, unless no other
  claim gives its part). A colour's word, a siding word and a roof's ridge
  direction follow their value (`wall.color`, `wall.material`, `roof.form`): one from another source stays
  unless its own source gives a different value for it. A roof below its eave is never published.
- **Hand and voice.** A pin sets a fact by hand. A source named in `corrections.spoken_sources` is the owner's
  own word: its claims are set by hand and stay until the owner changes them. Any other correction or
  contribution is weighed as `seen`. A pack claim with `unchecked: true` and method `observed_photo` is a photo
  reading nobody compared with the house and is stored as `estimated`.
- **Finished houses.** A house with an approved `house.model` or `house.description` keeps its outline; a
  newer one is recorded as `newer_outline` on the resolved outline and listed by `opentown flagged`, and never
  stops a publish.
- **Rule diff.** `opentown rule-diff` prints, by key and pair of sources, every standing fact that switches
  between the order before and this one, and writes nothing. `sync` refuses while any would switch, until
  `rule-diff:evidence-order` is named with `--reviewed` or in a pack's `rule_diff.reviewed` setting.

`as_of` is the day a fact was true, or null when that is unknown. A layer says where it comes from with
`true_date`: a `column` (each record's own date, read strictly: a bare number is a year or milliseconds only
when the layer says so, and a day that does not exist or comes after the fetch day is counted unreadable), a
`fixed` day for the whole layer, or `unknown`. The first day of a month, year or range is stored and the
precision stays in the manifest. The source's edit day and the day a file was loaded are never an `as_of`; the
edit day only reaches the correction review (`edited_on`). A value a column-dated layer repeats with a later
date closes the old fact and opens it again (pins move with it, and a fact derived from several takes the
newest of their dates); a layer-wide date never does. A date stored by a version that declares no true date
for its layer reads as unknown; nothing stored is rewritten.

Derived values and estimates are derived data. They are written as claims of seeder pack versions
(`core-derived`, `core-estimates`) keyed by a fingerprint of their inputs and code, so a rule fix
re-derives everywhere, a rerun with nothing changed writes nothing, and nothing is ever edited.

Resolve runs generic checks that write flags. The first: when an outline was recorded in or before
the year the building is dated, it is flagged `possibly_outdated` (the outline may show what stood
there before). No building is named anywhere; the data surfaces them.

### Where a fact came from

Every current fact has a source or names its inputs. An estimate's inputs are the claims it was worked
out from (`claim_derivations`), its method and version are in `recipe_version` (`estimate:<key>@<code>`),
and its note ends `; inputs: ...`: the outlines it stands on by thing, role and claim (the link table
holds facts only), or exactly that it used nothing about this building. An estimate written before
that is written again once. Links a pack wrote trace to the sources of the layers of that pack that declare the linking kind
(only links that count now). A claim a pack declares itself is credited to that pack version; only
what the resolver wrote must name inputs. `opentown trace` prints, by kind, how many current facts have a source, a license, a true date,
an unknown date and inputs, and lists those with neither a source nor inputs; publish refuses while
any exist (`core/src/trace.ts`).

### The scorecard

`opentown scorecard [--town ID] [--json]` says how clean the joined town is. It reads only, and counts things that
stand: not ended, not suppressed, still with an outline or a current claim from a source (a record its source dropped is not counted), and not resolved as gone. Every name comes from the town's packs: the kinds and links its layers declare and the
attributes its packs define. Each count is printed with the total it is out of, so it also reads as a share. Output is
`{town, totals, counts}`; the keys of `totals` and `counts` come from the packs, so two runs compare key for key.

- `totals`: by kind, how many things of the kind stand.
- `unjoined:SUBJECT:REL:OTHER`: things of kind SUBJECT that no standing thing of kind OTHER is linked to by REL. A
  building with no `on_parcel` parcel (`unjoined:building:on_parcel:parcel`); an address no building `contains`
  (`unjoined:address:contains:building`); a home no building points at by `has_record` (`unjoined:home:has_record:building`).
  It is out of the total of the SUBJECT kind. A `contains` link counts only while the resolved outlines still hold the
  target, as in the resolver. `same_as` is never counted: a thing with no twin is not a miss.
- `disputed_link:REL`: standing links of relation REL whose confidence is `disputed`, out of all standing links of REL.
- `disputed_value:KEY`: resolved values of attribute KEY whose confidence is `disputed` (equal sources disagree), out of
  all resolved values of KEY on standing things.
- Splitting by kind: where the source says what kind of thing it is (a park's address rightly has no building), a town
  pack names the attribute in the setting `scorecard.split_by`, as `{"address": "address.use"}`; the `unjoined` count of
  that kind then carries `by_kind`, its count per value (`unknown` when the thing has none).

`--list NAME` prints the stable keys behind one count, in order, at most `--limit` (200 by default); a disputed link
reads `FROM -> TO`. It prints no address, street or name, only stable keys. Code: `core/src/report.ts`.

### Estimates

| Key | Rule (tables and numbers come from settings) |
| --- | --- |
| `roof.form` | Ridge minus eave of a metre or more gives `gable`, else `flat`; a style table may override. |
| `roof.ridge_bearing_deg` | Long axis of the footprint's minimum-area rectangle. Roof heights stay measured. |
| `stories` | Eave height above ground, less a foundation, over a storey height. |
| `wall.material`, `wall.color`, `trim.color`, `roof.color` | A weighted palette (optionally by era), picked by a hash of the entity's stable key, so it holds across releases. |
| `frame.front_bearing_deg` | The outward bearing of the longest footprint wall facing the nearest road (the raw bearing toward the road is measured in metres and kept as `road_bearing_deg` on the estimator input). |
| `house` (estimated parts) | For a building in a published area, each home on its own box gets a window per bay per storey on each exposed side no other source describes (its size, pairs, spacing and sash set by the house's age, style and key, `core/src/estimators/window-rules.ts`), and one door on the front, as `estimated` parts (`core/src/estimators/parts.ts`). A side counts as described when any other source has a `side` marker or a part on it. Stacked homes split the storeys. `openings.front` is no longer written, and the shell draws no textured windows for a building with a `house`. |
| `homes` | The homes in a building: one per per-home record it links to (`has_record`), matched by the numbers on the address points inside it, with number, unit and storeys each. A record for a whole range ("1-3") splits into one home per number, marked estimated. Homes sharing one street number, or each with fewer storeys than the building, are `stacked`; otherwise `side_by_side`, and each gets an equal share (`span`) of the front's run, ordered the way numbers rise among the neighbours on the same street. Arrangement and sides are always estimated. |

### Roofs and heights from the laser scan

The `roof-scan` pack (`packs/roof-scan`) holds one point inside each building the scan reads, written
by `building-models/roof_scan.py` from an outline and the scan's points (it reuses the kept plane fitter
in `survey.py`). A reading is a `measured` claim on a `roof_scan` entity; the building takes it through
a `contains` link with rule `sole`. The shape and ridge direction copy with `"strength": "source"`, so
they are `measured` and replace the estimates by rank alone; where the scan is not clear there is no
claim and the estimate stays, labelled estimated. Only two readings are made: a gable (two big planes
falling in opposite directions, the ridge square to the fall) and a flat roof (one level plane). Hip
readings were wrong about half the time in a trial, so hip, gambrel, mansard and every unclear roof stay
estimated. The eave, top and ground (`height.base_elevation_m`, from ground points around the footprint) heights copy as `derived` and only fill a gap, because statewide outlines
carry no heights but a town's own recorded ones are never replaced or disputed. The data file is
private to a deployment (the shipped one is empty), like the property-card accounts: it lives in a private pack with its own name. A town's building layer must declare a `contains` link to `roof_scan`, or its buildings take nothing from the scan. Equal-slope hip roofs are kept estimated even when two long slopes dominate: any other steep plane of 5% or more of the roof rules a gable out.

Doors and walks are three fields of their own, so a measured or photographed value under the same
key replaces the estimate with no code change (a walk estimated after a door is replaced starts
from the replacement). Positions are longitude and latitude.

| Key | Rule |
| --- | --- |
| `door.positions` | One door per home (one for a building without homes), on the wall facing the street at the middle of the home's share of the front, with the steps up to a floor that sits above the ground (`estimate.foundation_m` over `estimate.step_rise_m`). |
| `door.style` | From the `estimate.door` setting: a plain wooden door. |
| `front_walk.paths` | A straight run from the base of the steps to the sidewalk's lot-side edge (half the road surface plus the sidewalk), shifted along the street until its whole width clears every other building and every neighbour's lot (the parcels the buildings stand on, `on_parcel`); the public strip between a lot and the sidewalk stays open. With no lots, it stays nearer this building than any neighbour beside it. The sidewalk is the one on the house's side of the road, and none where the road records none. Style from `estimate.walk`: a light concrete walk a metre wide. A walk with no clear way stops short and says it does not reach the sidewalk. |

A photo-checked correction is a claim on the same key with method `observed_photo`; it outranks the
estimate by rank alone, and revoking it brings the estimate back.

## Publish

`publish` writes, for each published coverage area, whole entities (polygons and points by a point on
their surface; road centrelines cut at the area edge so the walk ends where the area ends) into
GeoJSON chunks on a fixed square grid in the town frame, one FeatureCollection per layer per chunk.
Every value carries its provenance (`_p`: method, confidence, source key) and any flags (`_f`). The
release manifest lists the frame, layers with their recipes and inspect templates, attribute labels,
areas with start cameras, the chunk index, enabled features, credits and the pack versions used.

Files are content-addressed (`data/blobs/<sha256>.json`, cacheable forever). The one mutable file is
`data/<town>/live.json`, pointing at the live manifest. The store is a local folder or any
S3-compatible bucket.

Why semantic chunks and not baked meshes or vector tiles: the payload stays small, every surface
keeps its provenance, the same code renders proofs headlessly, and the files are open data anyone
can read. Vector tiles clip polygons at tile edges, which breaks procedural buildings; baked 3D
tiles lose per-value provenance. A 2D overview and far-field massing for whole-town scale come later.

### Trees

Keys (pack `street-keys`): `tree.species` (the town's word), `tree.habit` (round, oval, vase, columnar, pyramidal, weeping, spreading, conifer, multi_stem, ornamental), `tree.height_m`, `tree.dbh_m`, `tree.crown_spread_m`, `tree.crown_base_m`, `tree.leaf`, `tree.in_leaf` (false: up close the tree draws no leaf cards and casts only its branches' shadow; unset means in leaf), `tree.standing`. Without a `tree.habit` claim the habit comes from the `tree.habit_table` setting (species word to habit; empty until a town's tree pack fills it) and falls back to `tree.default_habit`. The `tree` recipe draws summer leaf from three seeded crown variants per habit with `InstancedMesh`, scaled so the drawn height and spread equal the values; draw calls follow habits in use, not tree count. Past 150 m a four-sided cone per crown replaces them. A missing size is filled from the habit and is estimated. A tree with `tree.standing` false is not drawn. A stronger claim (`observed_photo`, `seen`) on any key overrides the town's value.

Water look: a `surface` layer with `render.look: "water"` draws each level outline as one mesh, so a pond or lake is one draw call and none when no water is in view. The material is Open Cambridge's river water, their file `viewer/memorial-water.mjs` at its own path (MIT, see `NOTICE.md`): wind on the water with gusts and foam, the shore and trees reflected from a mask of the water's outlines, the sun and moon glinting. The adapter is `engine/src/render/water-material.ts`: it converts metres to feet (their scene is in feet), gives their shore mask the layer's water outlines and the town's trees, and sets one wind (`water.wind_mps` in the town's settings, default 4 m/s, from the west) with no current. The mask's box is worked out from the water, not written in. Their module is a separate chunk, loaded the first time a water comes into view; until it arrives the mesh shows one flat colour, so the opening download is no bigger. Their material and their wave picture are made once and shared by every water layer. Their second drawing of the scene (the mirror) is not used, so a phone pays the same as a desktop. The scene's own sun sets the hour they are given (a low sun is calmer; at night the moon glints). A proof render holds the clock at 0, so two runs give one picture. The surface keeps its level and shore skirt. A polygon's inner rings are islands: the water is cut around them and the ground keeps its scan there. The build returns `waterHeightAt(e, n)` (the level plus a ripple up to 3 cm, or null off the water) for rowing. Test: `engine/test/water.test.ts`. A water outline (a `surface` layer with `render.look: "water"` or `render.level: true`) is published when it touches the area, not only when its middle is inside, and is filed whole in every grid square it touches (the copies are only in the chunk index: counts, the far view and the overview hold it once). It carries `water.level_m`, one level worked out once at publish from the ground along its own shore, so every square opens its lawn for the whole outline at the same level; an outline without one (an older release) is worked out from the ground each square sees. A streamed town draws each body once, by its id (`engine/src/streaming/waters.ts`): the first square that holds it makes its mesh, the last to go takes it away, and `query.waterHeightAt` answers from it. The mesh stands in one group of its own that is always in the scene (`WaterBodies.root`), shown while any holding square is shown; it never hangs in a square's group, which the tile library takes out of the scene with its tile. The far view draws the lake at the published level, a little under the near water, so the near water lies on top. A later area that reaches a lake lists every chunk the lake is filed in. Tests: `engine/test/street-waters.test.ts`, `core/test/water-cells.test.ts`, `core/test/water-outlines-db.test.ts`, `tests/e2e/streamed-lake.test.ts`.

Parked cars: a `ribbon` layer with `render.parked: true` also has made-up cars along both curbs of its roads and one in each driveway a whole car fits in, so the town looks lived in. It is a setting of the road layer, not a layer of its own, so the roads are published once and a tap on a road still finds the road. Where a whole car fits is worked out by rule in `engine/src/parked.ts`, in metres, with no random draw, so the same town always gets the same spaces: a space is kept only where the longest, widest body, and its shift along the space, stands inside the road's own paving (every corner, so on a bend too), clear of every corner and crosswalk (the side road's half width plus the curb's round and a crosswalk's band, from where roads cross or one runs onto another; two pieces of one street meeting end to end are no corner), of each driveway's outline and the strip in front of it, of each house outline, and of each tree and pole. A road with no room for a lane left between the rows, a bridge and a road over another have none. What stands in the way is read from the features of the layers (`standingFootprints`, `standingDrivewayRings`, `standingTreePoints`, `standingPostPoints`), so the order of the layers does not matter. A streamed square plans the cars on the whole roads of the nine squares round it, with the houses, drives, trees, poles and props of all nine, and draws only the cars that stand inside it, so a car is drawn by one square and only one. Which spaces hold a car, which car and which paint is Open Cambridge's own draw (`viewer/parked-cars.mjs`, with the bodies of `viewer/vehicles.js`, at their own paths; MIT, see `NOTICE.md`, which lists what is not used): the adapter `engine/src/render/parked-cars.ts` turns the rows into their unit, gives them a table of spaces made here instead of their Cambridge one, and keeps the layer in one group scaled to metres. Every square's cars are one set, `ParkedFleet`, as `WaterBodies` does for water: one limit for the page (50 cars within 107 m, and 22 within 64 m on a phone, the nearest), one instanced draw for each kind of body and one more for the shade. Their modules are a separate chunk, loaded the first time a camera is within 400 m of a row; a town with `parked.fill` at 0 never loads them. Settings of the town: `parked.fill` (0 to 1, the share of spaces taken, default 0.5; 0 draws none) and `parked.drives_on` (`right` or `left`, default `right`: which way the cars on each side face). Every car is an illustration, none is a car anyone saw. Not yet: cars on a road too narrow for both sides (none are drawn on one side only). Tests: `engine/test/parked.test.ts` (every car of the invented town against every rule), `engine/test/street-parked.test.ts` (a streamed square, and the page's limit).

### Paint

The `line` recipe draws each line feature as a thin flat strip on the road: lane lines, bike lane edges, bus lane lines. Strips are mitered at bends, so no gap shows. They lie 3 cm above the road's top (its crown and slope, `Way.faceAt`; the ground where no road lies) and are cut only where that height bends by more than 6 mm, so a straight line on flat ground is two triangles. Lines of one color in one chunk-sized cell are one mesh and one draw call. Paint is not picked and not walked around, and a mesh is hidden past the distance where its widest line is under half a pixel on a phone (about 140 m for 0.10 m). Settings, in the layer's `render`:

| Setting | Meaning |
| --- | --- |
| `width` | Attribute that holds a feature's width in metres. A missing or non-positive value falls back to `default_width_m`. |
| `default_width_m` | The layer's own width, metres. Default 0.10; never more than 1. |
| `color_from` | Attribute that holds a feature's color: one of `white`, `yellow`, `red`, `green`. Any other value is refused with that list. |
| `color` | The layer's own color, one of the same four. Default `white` (off-white). |
| `on_road` | Paint lies on the road's top (default `true` for `line`). `false` follows the ground. |

`surface` takes `color_from` too (the layer's `color`, a hex string, still applies to a feature with no value; a layer without `color_from` draws exactly as before) and `on_road: true`: the shape is then cut to within 6 mm of the road's top and lies 3 cm above it, across the crown and at a junction, where the ground would put it under the road. A layer that does not say `on_road` draws on the ground as before. Tests: `engine/test/line.test.ts`; pictures: `tests/e2e/paint.test.ts`.

## Renderer

`engine/` loads a town's live release, builds each layer with the recipe it names, lights it with
the sun for the town's place and time (daylight and shadows), and runs the walk feature when the town enables it (else the first
feature listed); other modes start from a start point. The carried modules (`engine/oc/`) work in feet and positional records; one adapter
(`engine/src/adapters/frame.ts`) converts at the boundary. Building solids use measured eave and top
heights with the carried roof clipper, so a ridge never bridges a notch.

Features are found by a build-time glob of `features/*/src/feature.ts`; adding one edits no core
file. The feature context (`engine/src/feature.ts`) is the whole surface a feature may touch: scene,
camera, town, clock, input, queries (ground height, movement with collision, nearest road point,
picking, inspection) and UI hooks.

Walk mode: drag to look, a thumb stick or keys to walk, tap a house to see every value with how it
is known, tap the street to walk there. Keys walk (2.2 m/s), Shift or the stick's rim runs (10 m/s,
100 m in about ten seconds), and the stick ramps between them; tap to walk reaches 150 m and runs
to a far spot. The town's `walk.speed_mps` and `walk.run_mps` settings override the speeds. The
carried collision steps a foot at a time, so the top speed on a slow frame cannot pass a wall.
Tapping a house that holds several homes lists them, the home on the tapped side first. The panel says when the door and the walk are estimated.

### Streaming the whole town

An area of more than 64 chunks in a release with a tile pyramid is the whole town: `loadTown` returns it
as `streamed` and fetches none of its chunks, and the viewer draws it from the pyramid alone (nothing is
drawn twice). A smaller area opens as before. Tiles hold heights above sea level, and the tile group is
lowered by the town's datum so they stand on the scene's ground. A wide area's chunk index is a file of
its own (`area.index`), so a small area's first download does not grow when a wider area is published. A
building in the rough files stands on the release ground when there is one, with its recorded eave and top
moved by the same amount. The tile index is a standard 3D Tiles `tileset.json` in three levels: an 800 m overview
(LOD 2), 400 m squares with true outlines and roofs (LOD 1), and the 200 m street files (LOD 0). The
engine adopts the `3d-tiles-renderer` library (pinned at 0.5.5) for the loading queue, cancelling, the
byte-counting cache and the detail picking; `engine/src/streaming/tiles.ts` is the adapter and holds
no scheduler, cache or picker of its own.

- **Order.** The rough town first, then what is in view, then the nearest squares. The library's queue
  carries one comparator of ours (coarser level first, then its own nearest-in-view order), and the
  tiles' own `loadSiblings` is off so a square shows when its own files are ready; the coarser tile
  stays up until then, so there is never a hole.
- **Tiles.** `parseToMesh` decodes a tile's records (the decoder lives in `contracts`, shared with the
  publisher) and builds one mesh with the chunk builder. Each mesh sits at its tile's origin with its
  vertices near zero; each vertex carries an index into one shared table of version rows; the mesh
  keeps its part ids (`userData.town`). The index's east-north-up frame becomes the engine's with one
  rotation of the tile group.
- **What a tile draws.** A building is its true outline with the roof form and the colours its look
  names (`unpackLook`), standing from a foundation down to the lowest ground under its outline (the file's
  per-feature skirt); a tree is a trunk and a crown, its height carried in `facade.floors`; a road is a
  strip of its recorded width (`facade.uv_cm`, flag `FLAG_ROAD`) laid on the land; water is a level sheet.
  A colour is a row of the shared table, so two buildings of different recorded colours differ at every level.
- **The land.** Each superchunk has a small land file (a `ChunkGround` on a 20 m grid, `land` in the
  pyramid manifest), made from the release ground. The page draws it under everything (`land.ts`), so
  buildings and roads stand on hills, not on a flat sheet; roads are laid on it. Without ground there is no
  land file and the flat sheet stays. The rough town's files (tile index, land, overviews) start downloading
  as soon as the pyramid is known, before the scene is made, and the library takes them from there.
- **The nearest squares are the real street.** The tile library still picks, queues and drops every
  square's tile; each street-level tile shows its simple form. For the nearest squares (within about 170 m,
  never more than nine, one built at a time) `street.ts` reads the square's own layer files and the ground
  of the eight squares round it from the area's index and builds it with the recipes, `Ground`, `heightfield`
  and `roadWays` a small area uses, in small steps (a few roads, a piece of ground, one feature of a layer) with a turn of the page between as the time slice is used. Roads are cut at the
  square's edge so two squares never draw one twice. The street is put in the tile's own group and the
  simple form leaves in the same step, so a square is never empty; when the walker moves on it is freed and
  the simple form is drawn again (`near.ts`). Walking uses the near squares' own ground, walls and picking.
- **Memory.** The cache cap is set from `STREAM_DEFAULTS` (300 MB by bytes) on the library's own cache,
  one per page. Each tile owns its material, so the library freeing a dropped tile frees nothing shared.
- **One release.** A session pins the release it opened. A newer one is offered, made at a safe point
  (the shown one at rest) and loaded out of sight, and replaces the shown one in one step once it is at
  rest. A pinned release's fetch refuses any file its own index does not list.
- **History and provenance.** A walk fetches neither: the past sidecars are not in the tile index, and a
  superchunk's provenance file is read the first time something there is tapped (`loadPyramid().inspect`).
- **Recovery.** The canvas holds a lost WebGL context back from the browser so it can restore, stops
  drawing, and starts again on the restore. The pixel ratio is capped at 2. A browser with no WebGL2
  calls `onNoWebGL2` and the open fails with `WebGL2Unavailable`, for the page to show its 2D map. The
  camera and the moment of the town are kept per tab and a reload resumes there; a camera in the address wins over the kept camera and moment.

Other modes start from walking. A town lists a feature in `town.features` and its start points in the
setting `<id>.start_points` (`{ lon, lat, yaw_deg?, radius_m? }`, radius 12 m unless given;
`engine/src/start-points.ts`). Within the radius of one, the mode is listed in the mode switcher; the feature's code
is fetched only on the pick (the glob is lazy, and `tests/guards/lazy-features.test.ts` holds that nothing else
imports it). The contract grew for this: `query.inArea`, `input.held` and `input.setPads` (held touch pads that replace the
stick, each with the keys that do the same), `ui.setAction` (one button), and `modes.leave(to)` (back to walking
at a point). The map switch is off while a non-walking mode runs.

Mode switcher (`site/src/mode-switcher.ts`): one 44 px round button at the top right, under the info button, showing
the icon of the mode you are in; a tap opens a row of the others to its left (touch, Enter, arrows and Escape all work).
A mode says what the switcher needs in `features/<id>/src/mode.ts` (`defineMode`: name, icon, and `usable(here)`, true
for a boat only within reach of a start point), a file that imports nothing but the engine and loads with the page,
so the mode's own code still waits for the pick. `engine/src/modes.ts` lists the modes the town enables, the build has
(no `mode.ts` and no code: not shown, nothing breaks) and that are usable where the walker stands, the running one always
included; the switcher hides with fewer than two. Picking one calls `viewer.pickMode(id)`: another mode is left by its
`leave()` (or where the camera is), then the pick starts at its start point, or where the walker stands when it has none;
picking the person comes back to walking. `?go=<mode>` opens in a mode (`site/src/places.ts`, listed in `docs/links.md`);
the page writes `go` while a mode other than walking runs. Bike, car, drone and paddle are listed in the Arlington pack
and appear when their code (`features/<id>` with a `mode.ts`) is built.

On foot, by bike or by car the walker stops at the water's edge: `query.move` (`engine/src/viewer.ts`), after the walls and the area's edge, refuses a step from land onto water (`query.waterHeightAt`) and slides along the shore when a step east-west or north-south alone stays on land. A step from water is free, and water under a way (a road, a sidewalk or a bridge deck, `Ground.onWay`; a walk drawn as flat paving is not one; the rule is `stepAshore` in `engine/src/water-edge.ts`, tested in `engine/test/water-edge.test.ts`) is not water for this. A boat does not move through `query.move`, so rowing is unchanged.

Row mode (`features/row`): the boat floats only where the drawn water is (`query.waterHeightAt`; an island is a
hole in the water), with its whole hull on it. Two held pads, Left oar and Right oar (keys A and D or the arrows):
both drive it straight, one swings it away from that oar, and with the oars up it glides and slows
(`features/row/src/boat.ts`). It launches on the nearest water to the start point, and Leave boat (or Escape)
puts the walker on the nearest dry spot, an island's included, clear of buildings. An area that loads whole
answers `waterHeightAt` from its drawn water. A streamed area offers its start points too, but builds only the squares
near the walker and draws each lake once by its id (a lake is filed in every square it touches), so a mode that moves on water (`FeatureDefinition.water`)
has the whole pond read on the tap, not before (`engine/src/streaming/pond.ts`): the button says "Loading pond", the
`surface` layer files of the squares within three of the start's square are read four at a time, with the ground files of
the squares the outlines' corners lie in (for the water's level, as the street finds it), and nothing else (no roads,
houses or meshes). `waterHeightAt` then answers only where that outline is known, islands being holes, so the boat never
floats on water not known yet; a pond that touches no square within three of the start's square is not found. A read that fails or
takes over 20 s leaves the walker on foot with "Pond did not load. Try again." and the button back. Squares keep loading
round the boat as round the walker. Tests: `features/row/test/streamed-pond.test.ts` (shores, an island, a failing read),
`tests/e2e/row-streamed.test.ts` (the whole way in a browser). A new pond needs a `row.start_points` entry and
its `surface` layer drawn with `render.look` water (only that look answers how high the water is), in a town
whose pack lists `row` in `town.features` (the Arlington pack does; with no start point set the town looks as before).

Paddle mode (`features/paddle`): a canoe or a kayak, one mode with the choice inside it (the `paddle.boat` setting names the
first; a tap on the picture or B swaps them where the boat lies). It moves on Open Cambridge's boat code, at its own paths
(`river/sculling.mjs`, `viewer/rowing-stroke.mjs`): `features/paddle/src/boats.ts` gives each boat's length, weight, drag, stroke
and turn, in metres, to `rowQuad`'s optional last argument (the one marked change inside their file, whose defaults are theirs
so the crew boat moves as before; `features/paddle/test/boats.test.ts` holds that). The hull and paddle are plain shapes made in
code (`look.ts`). Water, shore and islands are asked with `query.waterHeightAt` alone; its places to get in are the setting
`paddle.start_points`, the same shape as rowing's. Three pads (Left, Paddle, Right); S or Left with Right together back water,
Shift sprints. The shore helpers are a copy of row's, since a feature never imports another. Test in a browser: `tests/e2e/paddle.test.ts`.

Round map (`features/minimap`, a panel, not a mode): normally a 120 px disc (held smaller where the screen has no room for it beside the stick, `fitMapSize`) in the bottom right corner, the mirror of the
walking stick (the stylesheet's `--round-size`, `--round-in` and `--round-up` are the stick's and its own). Walking, it normally shows
the 200 m round the walker with the heading up, north marked on the ring, and a mark at the middle; a tap opens the
overhead view afresh above where the walker stands (never where the last visit left it), and a drag that starts on it turns the view (`createInput`'s `round`
element: a tap on it is `roundTaps()`, never a scene tap). Overhead it shows the whole town, north up, with the mark
at the ground in the middle of the screen, and it lets touches through to the scene. The radius (50 to 500 m, normally 200),
the size (80 to 160 px, normally 120), whether it shows and whether it turns are the person's settings
(`engine/src/ui/map-settings.ts`), made in the Settings menu (`site/src/settings-panel.ts`, the last row of the saved
places list), kept on the device (`site/src/map-settings.ts`) and read by the map every frame through `ctx.map.settings()`,
so a change shows at once; hidden, the map draws nothing and the view switch stands in its place. It draws on a 2D canvas from
`ctx.map.shapes()`, the outlines of the roads, buildings and water (`engine/src/map-shapes.ts`). A streamed town has
its own reader for them (`engine/src/streaming/outlines.ts`): the map says what it shows with `ctx.map.need()` (the
disc round the walker, or the whole town), the squares' layer files are read nearest first, four at a time, each once,
and `ctx.map.revision()` says when more came in. Its colours follow how the scene is lit, its ring the page's scheme. It is cut to the
disc, and only when the walker moved or turned by three quarters of a pixel (`needsDraw`). It adds no 3D pass and
costs under 1 ms a frame (`features/minimap/test/feature.test.ts`). A town turns it on by listing `minimap` in
`town.features`; the viewer starts it after the first picture and the far detail (`PANEL_FEATURE_IDS`), and a proof
render has none. While a card is open on a phone held sideways the disc waits. Boxes at three screen sizes, with a card open, and its cost in a browser: `tests/e2e/round-map.test.ts`.

The time-lapse (`engine/src/ui/timeline.ts`) has no button on the page. A streamed town opens it from a link with `?year=`
(`opts.year`), or from code with `viewer.timeLapse.open()`; its bar has Close, and closed it shows nothing. A town opened whole has none.

The viewer has a deterministic mode (`?render=1&time=...&camera=...`): fixed time, fixed camera,
device pixel ratio one, no animation. The golden-image test uses it, and so will proof renders.

## Commands

```sh
export DATABASE_URL=postgres://...            # any Postgres with PostGIS available
export OPENTOWN_PACK_DIRS=/path/to/more/packs # optional, ":"-separated
bun run opentown db provision                 # create if missing, enable PostGIS, migrate
bun run opentown sync                         # install packs, ingest what is new, link
bun run opentown check-pack DIR --town ID     # what a pack folder would do, nothing kept: drift from standing facts, holds
bun run opentown resolve                      # resolved values, estimates, checks
ARTIFACT_STORE_URL=file:///tmp/out bun run opentown publish
bun run opentown build-site --out dist        # all of the above plus the static shell, in one folder
bun scripts/serve.ts dist                     # serve it locally
```

`build-site` writes `version.json` (`{"sha": ...}`), `_headers` (immutable blobs, short-lived
pointers) and, with `OPENTOWN_NOINDEX=1`, noindex headers and a disallowing `robots.txt`. Any static
host that serves the folder with a fallback to `index.html` can host it.

`OPENTOWN_CACHE_DIR` keeps raw source responses on disk so repeated local runs need no network.

## Tests

- `bun run smoke`: the site builds with the invented town and a headless browser finds the page ready,
  draws a frame, opens a house with a tap, walks and sees no error (`tests/smoke`).
- GitHub runs the tests side by side (`.github/workflows/check.yml`); `tests/ci-parts.ts` says which job
  runs which, and a guard test holds that every test runs once.
- `bun run check`: lint, typecheck, unit tests, guards, and the end-to-end test (needs
  `OPENTOWN_TEST_DATABASE_URL` pointing at a disposable Postgres server; every test makes its own
  database named `*_test` and drops it).
- **Behavioural proof of no hard-coding:** Testville (`tests/fixtures/packs/zz-testville`) is an
  invented town in another hemisphere, with a different projection, metric fields and its own field
  names. It runs from an empty database to a served, walkable site.
- **A layer needs no code:** the end-to-end test adds `tests/fixtures/extra-packs/zz-benches` with
  the same code and checks the new layer is published, drawn (the render changes) and inspectable.
- **Golden image:** the deterministic render of Testville is identical twice in a row and matches
  `tests/golden/testville-cam1.png` within a tolerance for software GL differences between
  platforms.

## Built so far, and what changed from the first plan

Slice 1 (the steel thread) is built: contracts, schema, connectors, install, ingest, resolve with
estimates and the currency check, publish, the renderer with four recipes, walk mode, the site
shell and the guards. Changes made while building, and why:

- **Links match on a shared attribute** instead of a target's stable key, because real parcel data
  has one record per unit and outbuildings that carry a neighbour's parcel id.
- **Road centrelines are cut at the area edge**, so a walk ends where the published area ends.
  Polygons and points stay whole.
- **Openings are a per-face bay count** in this slice, drawn by the facade texture, not boxes.
- **The site is one static folder** (shell and data together) so any static host serves it; the
  store also writes to an S3-compatible bucket for when data outgrows a folder.
- **Display length units are a town setting**, so a town can show feet beside metres without code.

## Later slices

| Slice | Contents |
| --- | --- |
| 2. Ground truth and look | Terrain from public elevation data, detailed trees, lighting modes, roof planes from lidar, scheduled source refresh. |
| 3. Open the contracts | More connectors (bike share, transit), bike mode, a second town from packs alone, a pack check command, contributor docs, whole-town publishing with far-field massing and a 2D overview. |
| 4. Evidence and proof render | A headless render service with colour, class and depth passes, evidence and camera tables in use, a server-side camera solve, maintainer corrections from photos, a side-by-side page. |
| 5. Contributions, shadow mode | Accounts, an upload page, an API and MCP server, a contribution state machine; every decision held for a maintainer while the pipeline's verdict is recorded beside it. |
| 6. Automatic merging | Calibration against a truth set, a policy switch per town, takedown and detail-cap flows, cost limits. |

## Photo contributions (slices 4 to 6)

Neighbours improve their street with their own photos and their own Claude subscription.

1. A contributor signs in to Open Town, accepts the photo terms and gets an Open Town token. Open
   Town never sees a Claude login, key or session.
2. They upload photos on a phone page (pick the house on the map). Photos always reach Open Town
   first; their Claude reads them back through Open Town's server.
3. Ingest scrubs each photo (strip metadata, keep only capture day, focal length and a coarse
   location in a private table, blur faces and plates, re-encode) and opens a job.
4. Their Claude connects to the Open Town MCP server, takes a job, marks reference points in each
   photo against named 3D anchors from measured claims, proposes changes to contributable keys,
   previews, and submits.
5. The pipeline re-solves every camera against the base release's measured anchors (and freezes it
   before scoring), renders the base and the change from the same camera, scores both against the
   photo, and decides: merge, hold for a person, or reject with machine-readable reasons.

Rules that make this safe:

- A contribution may only claim keys marked `contributable`, with values from closed vocabularies.
  Photos are evidence, never render inputs, so a photo-textured wall is impossible by schema.
- Measured facts outrank photos: a contribution cannot move an outline or exceed measured heights;
  such a change is always held.
- Previews return scores only for tuning photos; held-out photos are scored once at submission;
  attempts per building per day are capped.
- All gates must pass for an automatic merge (policy, real photo, camera solve, right building,
  structure match after the change, improvement over before, held-out photos, and a judge model's
  veto). Thresholds live in a policy table, not code. Automatic merging turns on per town only after
  a shadow period where every decision is also made by a maintainer and the pipeline agrees often
  enough, with a set of deliberately bad cases that must never merge.
- One merged contribution is one pack version: reverting is a revoke, a resolve and a new release.
- Contributor photos are private by default; the public sees "checked against a photo" and a date.
  An owner or resident asking for less detail gets an entity restriction, honoured without proof of
  ownership because it only removes fidelity: publish clamps that entity to its public-record
  massing.

### What slice 1 already provides so this is not a retrofit

1. Claims and outline claims are append-only, owned by a pack version, and carry a nullable
   evidence id; the evidence table exists, empty.
2. Pack versions can be revoked, and resolve ignores revoked versions; a test proves revoking
   restores the prior resolved state exactly. Revoking closes the version's facts and keeps them as history (a
   home is never deleted) and is refused while a later version of the pack has loaded. `opentown remove-pack`
   takes a whole pack out and refuses, with a list, when other data rests on it; `opentown detach` takes one
   record off a thing it was wrongly matched to. A load that would close, replace or split a house, or move an
   id between trees or street things, is held with a named list (`sync --reviewed ID` loads it once looked at); a
   second source for a kind the town already draws needs a `conflate` entry; a record that fits two things almost
   equally well is listed and not matched.
3. Releases are immutable, numbered, content-addressed, and record the pack versions they used.
4. Estimates are claims in a low-ranked seeder pack, and a home's windows and doors are parts of its `house` value (see `docs/house.md`).
5. The camera contract lives in `contracts/` (position in the town frame in metres, orientation,
   vertical field of view, image size, optional distortion) and is used for start cameras.
6. The engine has the deterministic headless entry, used by the golden-image test.
7. Published entities carry stable ids, and the mesh builder keeps per-entity triangle ranges.
8. Attribute definitions carry `contributable` and `public`; entity restrictions exist and publish
   honours the detail cap.

## Licences

Code is MIT (see `LICENSE` and `NOTICE.md`). Each source's licence is a row; publish refuses a
source whose licence forbids redistribution, and a source whose terms are not yet confirmed is
published with credit and listed on the town's credits panel.
