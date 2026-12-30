# Open Town

Walkable, open 3D models of towns, built from public data and served from a database. Every surface
says how it is known: measured, recorded, or estimated. Start with
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); run it with `bun install`, then the commands there.

## Credit

Open Town began as a fork of [Open Cambridge](https://github.com/burhanazeem/open-cambridge) and
keeps that project's renderer modules in `engine/oc/` and its laser roof reader in `building-models/`.
Both stay under the MIT License; see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). The rest of the
old project's code was removed once Open Town had improved on it; [docs/file-ledger.tsv](docs/file-ledger.tsv)
records what happened to every original path.
