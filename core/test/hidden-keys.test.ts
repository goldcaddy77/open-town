// The leak scan reads an entity's id and its key inside longer strings, such as a wire's `building:123:service_drop`.
// No database.
import { expect, test } from "bun:test";
import { applyPrivacyFirewall, canaryHits, namesHidden, type PrivacyPolicy } from "../src/privacy";

const ID = "6f1c2f6e-0a7b-4d0e-9c53-2b8f4a1e9d10";
const policy: PrivacyPolicy = {
  hidden: new Set([ID]),
  capped: new Set(),
  hiddenKeys: new Set(["building:123"]),
};
const blob = (text: string) => [{ kind: "inspect" as const, hash: "h", text }];

test("a hidden id or key is found inside a longer string, and not inside a longer number", () => {
  expect(namesHidden(policy, ID)).toBe(true);
  expect(namesHidden(policy, `note about ${ID} here`)).toBe(true);
  expect(namesHidden(policy, "building:123:service_drop")).toBe(true);
  expect(namesHidden(policy, "road:9:building:123:end")).toBe(true);
  expect(namesHidden(policy, "building:1234:service_drop")).toBe(false);
  expect(namesHidden(policy, "tree:123:service_drop")).toBe(false);
  expect(namesHidden(policy, "service_drop")).toBe(false);
  // Read as the canary scan reads it: any case, whole key, not part of a longer word.
  expect(namesHidden(policy, "wire to building:123:service_drop")).toBe(true);
  expect(namesHidden(policy, "BUILDING:123:service_drop")).toBe(true);
  expect(namesHidden(policy, "xbuilding:123:service_drop")).toBe(false);
});

test("the firewall drops an entry keyed by a longer string and a value that holds the key", () => {
  const out: unknown = applyPrivacyFirewall(policy, {
    spans: {
      "building:123:service_drop": { to: "pole:1" },
      "building:124:service_drop": { to: "pole:2" },
    },
    list: ["building:123:service_drop", "building:124:service_drop"],
    uses: { a: `wire for ${ID}`, b: "kept" },
  });
  expect(out).toEqual({
    spans: { "building:124:service_drop": { to: "pole:2" } },
    list: ["building:124:service_drop"],
    uses: { b: "kept" },
  });
});

test("the canary stops a file that names a hidden key inside a longer string", () => {
  const hits = canaryHits(blob('{"k":"building:123:service_drop"}'), {
    hiddenIds: [ID],
    hiddenKeys: ["building:123"],
  });
  expect(hits).toEqual([{ blob: "h", kind: "inspect", what: "hidden_entity", detail: "building:123" }]);
  expect(
    canaryHits(blob('{"k":"building:1234:service_drop"}'), { hiddenIds: [ID], hiddenKeys: ["building:123"] }),
  ).toEqual([]);
  expect(
    canaryHits(blob('{"k":"building:123"}'), { hiddenIds: [ID], hiddenKeys: ["building:123"] }),
  ).toHaveLength(1);
  expect(canaryHits(blob('{"k":"x"}'), { hiddenIds: [ID], hiddenKeys: ["building:123"] })).toEqual([]);
});
