# roof-scan

Data only. Roof readings from the state's aerial laser scan: a gable or flat shape with the ridge direction where
the scan is clear, and eave, top and ground heights. Hip, gambrel and mansard shapes are not read, so those roofs stay
estimated.

The shipped `data/roofs.geojson` is empty. A deployment writes its own with `building-models/roof_scan.py` into a
private pack, so the list of published homes stays private:

1. Make a pack folder with its own name (not `roof-scan`: two packs of one name stop pack discovery), holding its own
   copy of this pack's source, layer and derive rules, with the real `data/roofs.geojson` inside it.
2. Give that pack an `applies_to` naming the town, so the town picks it up.
3. Put the folder's parent on `OPENTOWN_PACK_DIRS`.
4. Bump the private pack's version each time the file changes, since a pack version is ingested once.

The town's building layer must declare a `contains` link to `roof_scan` (`{ "rel": "contains", "to_kind":
"roof_scan", "contains": true }`), or the readings never reach the buildings.

Heights: the eave, top and ground elevations (metres above sea level) copy onto a building only to fill a gap, so a
recorded height is never replaced. The scan carries no capture date; `roof_scan.py` does not skip newer homes, so keep
the building list to homes built before the scan.
