// Which packs on disk name the rule-diff list for which towns: only the towns a pack is, or would be, attached to.
import { expect, test } from "bun:test";
import type { LoadedPack } from "../src/packs";
import { packReaches } from "../src/sync";

const pack = (name: string, over: Record<string, unknown> = {}): LoadedPack =>
  ({ manifest: { name, ...over } }) as unknown as LoadedPack;

test("a pack names the list only for the towns it is attached to", () => {
  const townA = pack("a", { town: { id: "ta", includes: [{ pack: "shared" }] } });
  const shared = pack("shared");
  const wide = pack("wide", { applies_to: { towns: "*" } });
  const some = pack("some", { applies_to: { towns: ["tb"] } });
  const all = [townA, shared, wide, some];
  expect(packReaches(townA, "ta", all)).toBe(true);
  expect(packReaches(townA, "tb", all)).toBe(false);
  expect(packReaches(shared, "ta", all)).toBe(true);
  expect(packReaches(shared, "tb", all)).toBe(false);
  expect(packReaches(wide, "tb", all)).toBe(true);
  expect(packReaches(some, "tb", all)).toBe(true);
  expect(packReaches(some, "ta", all)).toBe(false);
});
