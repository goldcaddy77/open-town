# ma-arlington-cards

Data only. Source: the Town of Arlington Assessor's public property cards, one per home. Terms of
reuse are not yet confirmed with the town, so values are published with credit and listed on the
credits panel, and each can be withdrawn by revoking this pack version.

- Reads two pages per account (exterior and interior) and keeps a fixed list of building fields:
  house color, siding, frame, story height, roof structure, roof cover, foundation, living units and
  basement garages. Owner, sale, value and mailing fields are never looked for, and the card's
  photo and sketch are never requested. The pages list each field as a label and a value; `N/A` and
  an empty value both mean the town has not filled it in, and nothing is stored for them.
- A card describes one home. Its story height, living units and basement garages land on the card
  (`home.storeys`, `home.living_units`, `home.garages`), and a building takes them only when exactly
  one card sits in it (the `sole` derive rule). A building of several homes keeps its estimate.
- The card has no roof color, so the roof color stays an estimate and says so.
- One request every three seconds (`OPENTOWN_CARD_DELAY_MS`). A card is read once and kept in
  `.card-cache` (`OPENTOWN_CARD_CACHE_DIR`); a rerun makes no requests. A card with nothing on it yet
  is not kept, so it is read again later. A page with none of the known labels fails the ingest and
  says how many accounts it could not read.
- Homes with no basement garage count are listed in the sync log and counted as
  `missing_basement_garages`; nothing is guessed.
- The town's color words map to a small palette of muted house-paint colors in `pack.json`; the
  town's own word is kept beside it (`wall.color_word`, `wall.siding_word`), and a tapped house shows
  the town's word.

## The account list stays private

`data/accounts.geojson` in this pack is empty and stays empty. The list of accounts shows which area a
deployment publishes, so it never goes in this repository. Keep it in a private pack outside the
checkout:

1. Make a pack folder with its own name (not this one), holding its own copy of this pack's source
   and layer, with `data/accounts.geojson` inside it.
2. Give that pack an `applies_to` naming the town, so the town picks it up.
3. Put the folder's parent on `OPENTOWN_PACK_DIRS`.
4. Write the list into it with `bun run opentown card-accounts --town ID --out /path/to/private-pack/data/accounts.geojson`
   (run it after publishing). The command refuses an output path inside this checkout.

Bump the private pack's version each time the list changes, since a pack version is ingested once.
