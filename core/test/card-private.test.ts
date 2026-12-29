// What stays out of the public checkout and the credits: no database needed.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertOutsideCheckout } from "../src/card-accounts";
import { attributionOf } from "../src/publish";

const ROOT = join(import.meta.dir, "../..");

test("card-accounts refuses an output path inside the checkout, however it is written", () => {
  for (const p of [
    join(ROOT, "packs/ma-arlington-cards/data/accounts.geojson"),
    join(ROOT, "accounts.geojson"),
    join(ROOT, "packs/not-yet/data/accounts.geojson"),
    join(ROOT, "packs/../core/../accounts.geojson"),
    ROOT,
  ])
    expect(() => assertOutsideCheckout(p)).toThrow(/never written inside this repository/);
});

test("card-accounts allows a path outside the checkout, and refuses a link that leads inside", () => {
  const dir = mkdtempSync(join(tmpdir(), "opentown-private-"));
  try {
    const out = join(dir, "private-pack/data/accounts.geojson");
    expect(assertOutsideCheckout(out)).toBe(out);
    mkdirSync(join(dir, "elsewhere"), { recursive: true });
    symlinkSync(join(ROOT, "packs"), join(dir, "link"));
    expect(() => assertOutsideCheckout(join(dir, "link/x/accounts.geojson"))).toThrow(/never written/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two packs that read the same source key give one attribution entry", () => {
  const row = (key: string, publisher: string) => ({
    key,
    title: "Testville property cards",
    publisher,
    license: "testville-open",
    license_url: null,
    redistribution: "allowed",
    attribution: "Testville Assessor property cards",
    url: "https://cards.example.invalid",
  });
  const out = attributionOf(
    [
      row("property-cards", "Testville Assessor"),
      row("property-cards", "Testville Assessor"),
      row("roads", "Public Works"),
    ],
    new Set(),
  );
  expect(out.map((a) => a.key)).toEqual(["property-cards", "roads"]);
  // A forbidden source is still left out, whichever pack names it.
  expect(attributionOf([row("roads", "x"), row("roads", "x")], new Set(["roads"]))).toEqual([]);
});
