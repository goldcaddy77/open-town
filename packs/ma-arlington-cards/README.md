# ma-arlington-cards

Data only. Source: the Town of Arlington Assessor's public property cards, one per home. Terms of
reuse are not yet confirmed with the town, so values are published with credit and listed on the
credits panel, and each can be withdrawn by revoking this pack version.

- Reads two pages per account (exterior and interior) and keeps a fixed list of building fields:
  house color, siding, frame, storeys, roof structure, roof cover, foundation, living units and
  basement garages. Owner, sale, value and mailing fields are never looked for, and the card's
  photo and sketch are never requested.
- One request every three seconds (`OPENTOWN_CARD_DELAY_MS`). A card is read once and kept in
  `.card-cache` (`OPENTOWN_CARD_CACHE_DIR`); a rerun makes no requests.
- Homes with no basement garage count are listed in the sync log and counted as
  `missing_basement_garages`; nothing is guessed.
- `data/accounts.geojson` lists the accounts to read, each a point inside its building. The shipped
  list is empty. `bun run opentown card-accounts --town ID --out packs/ma-arlington-cards/data/accounts.geojson`
  writes the list for the published areas (run it after publishing), and the pack's version is
  bumped, since a pack version is ingested once.
- The town's color words map to a small palette of muted house-paint colors in `pack.json`; the
  town's own word is kept beside it (`wall.color_word`), so a color can change without reading the
  card again.
