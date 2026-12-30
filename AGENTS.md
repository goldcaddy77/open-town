# Working in Open Town

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. These instructions apply to any coding or
research assistant.

- Nothing about a town lives in code. Towns, streets, projections, units and special cases are rows
  loaded from data packs. `tests/guards/no-place-names.test.ts` fails if any file in the repository
  names one, outside the credits and the file ledger.
- Claims are append-only, and estimates are labelled as estimates. Never fetch owner names, mailing
  addresses or editor usernames.
- Keep one change reviewable. Commit on a topic branch; only the owner merges into main.
- Never edit `engine/pascal/` by hand: `scripts/copy-pascal.ts` copies it from one pinned commit.
- Pictures in `tests/golden` are rendered and approved by the pipeline. Never make or edit one by hand.

Checks, from the repository root:

```sh
bun install
bun run check
```

The end-to-end tests need `OPENTOWN_TEST_DATABASE_URL` (see the Tests section of the architecture).
