import { expect, test } from "bun:test";
import { choosePoles, type PoleCandidate } from "../src/publish/poles";

const span = { kind: "service_drop" };
const pole = (id: string, inside: boolean, spans: string[]): PoleCandidate => ({
  id,
  stableKey: id,
  inside,
  spans: Object.fromEntries(spans.map((k) => [k, span])),
});

test("a pole outside the area that serves a published building is kept with only its spans to published things", () => {
  const out = choosePoles(
    [
      pole("in", true, ["pole:edge:primary"]),
      pole("edge", false, [
        "building:h1:service_drop",
        "building:far:service_drop",
        "pole:in:primary",
        "pole:gone:primary",
        "pole:edge2:primary",
      ]),
      pole("edge2", false, ["building:h1:service_drop", "pole:edge:primary"]),
      pole("gone", false, ["building:far:service_drop"]),
    ],
    new Set(["h1"]),
  );
  expect(out.get("edge")).toEqual(["building:h1:service_drop", "pole:in:primary", "pole:edge2:primary"]);
  expect(out.has("gone")).toBe(false);
});

test("a pole outside the area that serves no published building is left out", () => {
  const out = choosePoles(
    [pole("in", true, []), pole("away", false, ["building:far:service_drop", "pole:in:primary"])],
    new Set(["h1"]),
  );
  expect(out.has("away")).toBe(false);
});

test("a pole inside the area keeps every span but a drop to a house the area does not draw", () => {
  const spans = [
    "building:far:service_drop",
    "building:h1:service_drop",
    "pole:nowhere:primary",
    "pole:in:primary",
  ];
  const out = choosePoles([pole("in", true, spans)], new Set(["h1"]));
  expect(out.get("in")).toEqual(["building:h1:service_drop", "pole:nowhere:primary", "pole:in:primary"]);
});

test("trimming an inside pole to no span leaves no wire key, no provenance and no empty by-entry map", async () => {
  const { trimSpans } = await import("../src/publish/index");
  const props = {
    "wire.spans": { "building:out:service_drop": span },
    _p: { "wire.spans": ["estimated", "low", null], _geometry: ["measured", "high", null] },
    _pe: { "wire.spans": { "building:out:service_drop": ["estimated", "low", null] } },
  } as never;
  trimSpans(props, new Set());
  expect(props).toEqual({ _p: { _geometry: ["measured", "high", null] } } as never);
});
