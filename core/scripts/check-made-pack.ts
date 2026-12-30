// Checks a pack of houses made from data as publishing will read it, with no database and nothing published:
//   bun core/scripts/check-made-pack.ts PACK_DIR
// The manifest is read by the same reader the sync uses, and every plan and description is compiled whether or not
// the pack has approved it. Prints how many houses it holds; throws on the first thing publishing would refuse, but for
// how far a house stands from its building's outline, which only the town's database knows.
import { HouseMade, readModelClaim } from "@opentown/contracts";
import { loadPack } from "../src/packs";
import { MADE_KEY, makeHouse, PLAN_KEY } from "../src/publish/made";

const dir = process.argv[2];
if (!dir) throw new Error("usage: bun core/scripts/check-made-pack.ts PACK_DIR");
const { manifest } = loadPack(dir);
const houses = new Map<string, Record<string, unknown>>();
for (const c of manifest.claims) {
  if (c.key !== PLAN_KEY && c.key !== MADE_KEY) continue;
  const id = JSON.stringify(c.entity);
  if (c.absent) continue;
  if (houses.get(id)?.[c.key] !== undefined) throw new Error(`${id}: the pack says ${c.key} twice`);
  houses.set(id, { ...houses.get(id), [c.key]: c.value });
}
if (!houses.size) throw new Error("the pack has no house made from data");
for (const [id, props] of houses) {
  const made = HouseMade.parse(props[MADE_KEY]);
  const built = { _id: id, ...props, [MADE_KEY]: { ...made, approved: true } } as Record<string, unknown>;
  if (makeHouse(built as never) !== "made") throw new Error(`${id}: not made`);
  readModelClaim(built["house.model"]);
}
console.log(`${houses.size} house${houses.size === 1 ? "" : "s"} checked`);
