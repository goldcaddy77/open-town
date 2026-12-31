// The license rules of a pack, the card, the gate a sync puts packs through, and which sources a public release
// leaves out. No database: the gate is given a stand-in that answers its few reads.
import { expect, test } from "bun:test";
import { License, PackManifest } from "@opentown/contracts";
import type { Sql } from "../src/db";
import { gatePacks } from "../src/pack-gate";
import type { LoadedPack } from "../src/packs";
import {
  blobFileNames,
  cardGaps,
  effectiveTerms,
  licenseChange,
  type StandingSource,
  sourceRefs,
  termsFindings,
  termsReport,
  withheldOf,
} from "../src/terms";

const lic = (id: string, redistribution: string, more: object = {}) => ({
  id,
  name: id,
  url: `https://testville.invalid/${id}`,
  redistribution,
  ...more,
});
const fullCard = {
  title: "Quillon data",
  url: "https://testville.invalid/data",
  source_date: "unknown",
  original_sha256: "a".repeat(64),
};
const pack = (name: string, licenses: object[], sources: object[]): LoadedPack => ({
  dir: `/nowhere/${name}`,
  manifestSha256: "m",
  contentSha256: "c",
  manifest: PackManifest.parse({
    name,
    version: "1.0.0",
    kind: "layer",
    title: name,
    licenses,
    sources: sources.map((s) => ({
      connector: "observation",
      publisher: "Quillon Council",
      attribution: "Quillon Council",
      ...s,
    })),
  }),
});

test("the strictest license wins and every maker that must be credited is credited", () => {
  const licenses = [
    lic("open", "allowed", { attribution_required: false }),
    lic("credit", "with_attribution"),
    lic("closed", "forbidden"),
  ].map((l) => License.parse(l));
  const made = (...from: [string, string][]) => ({
    license: "open",
    publisher: "Quillon Council",
    title: "Joined layer",
    made_from: from.map(([publisher, license]) => ({ publisher, title: `${publisher} data`, license })),
  });
  expect(effectiveTerms(licenses, made()).redistribution).toBe("allowed");
  expect(effectiveTerms(licenses, made()).credits).toEqual([]);
  const t = effectiveTerms(licenses, made(["Zebulon Survey", "credit"], ["Quillon Works", "closed"]));
  expect(t.redistribution).toBe("forbidden");
  expect(t.licenses).toEqual(["open", "credit", "closed"]);
  expect(t.credits.map((c) => c.publisher)).toEqual(["Zebulon Survey", "Quillon Works"]);
  // The same maker named twice is credited once.
  expect(
    effectiveTerms(licenses, made(["Zebulon Survey", "credit"], ["Zebulon Survey", "credit"])).credits,
  ).toHaveLength(1);
});

test("a source made from a stricter one is filed under the stricter license, its terms link included", () => {
  const licenses = [lic("open", "allowed"), lic("credit", "with_attribution")].map((l) => License.parse(l));
  const own = { license: "open", publisher: "Quillon Council", title: "Joined layer" };
  const t = effectiveTerms(licenses, {
    ...own,
    made_from: [{ publisher: "Zebulon Survey", title: "Zebulon Ortho", license: "credit" }],
  });
  expect(t.winner).toMatchObject({ id: "credit", url: "https://testville.invalid/credit" });
  expect(effectiveTerms(licenses, own).winner?.id).toBe("open");
});

test("a source cannot cite a license its pack does not define", () => {
  expect(() => pack("zz-a", [], [{ key: "a", license: "open", ...fullCard }])).toThrow(
    /cites license open, which the pack does not define/,
  );
});

test("a published file is named as the release wrote it: overview and past binary, a live file either way", () => {
  expect(blobFileNames("h", "overview")).toEqual(["data/blobs/h.bin"]);
  expect(blobFileNames("h", "past")).toEqual(["data/blobs/h.bin"]);
  expect(blobFileNames("h", "mesh")).toEqual(["data/blobs/h.json"]);
  expect(blobFileNames("h", "inspect")).toEqual(["data/blobs/h.json"]);
  expect(blobFileNames("h", "live")).toEqual(["data/blobs/h.json", "data/blobs/h.bin"]);
});

test("a source made from another must name a license the pack defines", () => {
  const bad = () =>
    pack(
      "zz-a",
      [lic("open", "allowed")],
      [
        {
          key: "a",
          license: "open",
          made_from: [{ publisher: "P", title: "T", license: "missing" }],
          ...fullCard,
        },
      ],
    );
  expect(bad).toThrow(/license missing, which the pack does not define/);
});

test("a card names maker, title, link or reason, license link, date and original, each refused with its reason", () => {
  const p = pack("zz-a", [lic("open", "allowed")], [{ key: "a", license: "open", ...fullCard }]);
  const s = p.manifest.sources[0]!;
  expect(cardGaps(p.manifest, s)).toEqual([]);
  // A reason stands in for a link and for a saved original; `unknown` is a true date.
  const reasons = {
    ...s,
    url: undefined,
    no_link_reason: "a hand count",
    original_sha256: undefined,
    no_original_reason: "seen on site",
  };
  expect(cardGaps(p.manifest, reasons)).toEqual([]);
  expect(cardGaps(p.manifest, { ...s, title: undefined })).toEqual(["it has no title"]);
  expect(cardGaps(p.manifest, { ...s, url: undefined })[0]).toContain("no_link_reason");
  expect(cardGaps(p.manifest, { ...s, source_date: undefined })[0]).toContain("source_date");
  expect(cardGaps(p.manifest, { ...s, original_sha256: undefined })[0]).toContain("original_sha256");
  const noLink = pack(
    "zz-a",
    [{ ...lic("open", "allowed"), url: undefined }],
    [{ key: "a", license: "open", ...fullCard }],
  );
  expect(cardGaps(noLink.manifest, noLink.manifest.sources[0]!)[0]).toContain("no link to its terms");
  expect(() =>
    pack(
      "zz-a",
      [lic("open", "allowed")],
      [{ key: "a", license: "open", ...fullCard, source_date: "last spring" }],
    ),
  ).toThrow();
});

test("terms that bar use are refused, share-alike is held until reviewed", () => {
  const noUse = pack("zz-a", [lic("shut", "no_use")], [{ key: "a", license: "shut", ...fullCard }]);
  expect(termsFindings(noUse.manifest).refused).toEqual([
    { source: "a", reason: "the terms of shut bar using it at all" },
  ]);
  const sa = (more: object = {}) =>
    pack(
      "zz-a",
      [lic("sa", "allowed", { share_alike: true, ...more })],
      [{ key: "a", license: "sa", ...fullCard }],
    );
  expect(termsFindings(sa().manifest).held[0]!.reason).toContain("share-alike");
  expect(termsFindings(sa({ share_alike_reviewed: "read by the council clerk" }).manifest).held).toEqual([]);
  // Through a source it was made from too.
  const via = pack(
    "zz-a",
    [lic("open", "allowed"), lic("sa", "allowed", { share_alike: true })],
    [{ key: "a", license: "open", made_from: [{ publisher: "P", title: "T", license: "sa" }], ...fullCard }],
  );
  expect(termsFindings(via.manifest).held).toHaveLength(1);
});

test("a license id already stored cannot take other terms; a changed name or link is not a change of terms", () => {
  const a = { id: "x", redistribution: "allowed", attribution_required: true, share_alike: false } as const;
  expect(licenseChange(a, { ...a })).toBeNull();
  expect(licenseChange(a, { ...a, redistribution: "forbidden" })).toContain(
    "redistribution allowed to forbidden",
  );
  expect(licenseChange(a, { ...a, attribution_required: false })).toContain("attribution_required");
  expect(licenseChange(a, { ...a, share_alike: true })).toContain("share_alike");
});

const row = (id: string, pack: string, over: Partial<StandingSource> = {}): StandingSource => ({
  id,
  key: "photos",
  pack,
  redistribution: "allowed",
  active: true,
  privateOnly: false,
  ...over,
});

test("a source that forbids republishing silences its own pack, not a same-named source in another pack", () => {
  const rows = [row("1", "zz-a", { redistribution: "forbidden" }), row("2", "zz-b")];
  const w = withheldOf(rows);
  expect([...w.ids]).toEqual(["1"]);
  expect(w.refs.get("1")).toBe("zz-a:photos");
  expect(w.refs.get("2")).toBe("zz-b:photos");
  expect([...w.refSet]).toEqual(["zz-a:photos"]);
  // Where nothing differs, the key stays as it is.
  expect([...sourceRefs([row("1", "zz-a"), row("2", "zz-b")]).values()]).toEqual(["photos", "photos"]);
  // A private copy carries what a public release leaves out.
  expect(withheldOf(rows, "private").ids.size).toBe(0);
});

test("private copy only counts in the pack's active version, and forbidden counts in any standing version", () => {
  const old = row("1", "zz-a", { active: false, privateOnly: true });
  const now = row("2", "zz-a", { active: true, privateOnly: false });
  expect(withheldOf([old, now]).ids.size).toBe(0);
  expect([...withheldOf([old, { ...now, privateOnly: true }]).ids].sort()).toEqual(["1", "2"]);
  // A newer version that moved to a forbidding license keeps the older rows' claims off the public release too.
  expect(
    [...withheldOf([row("1", "zz-a"), row("2", "zz-a", { redistribution: "forbidden" })]).ids].sort(),
  ).toEqual(["1", "2"]);
});

test("the list says what each source's terms are and what is held or unfinished", () => {
  const p = pack(
    "zz-a",
    [lic("open", "unconfirmed")],
    [
      { key: "a", license: "open", private_copy_only: true, ...fullCard },
      { key: "b", license: "open" },
    ],
  );
  const [a, b] = termsReport([p]);
  expect(a!.tags).toEqual(["terms not confirmed", "private copy only"]);
  expect(b!.tags).toContain("card incomplete");
});

/** Answers the gate's four reads: stored sources, any pack at all, the active manifests. */
const stub = (stored: { pack: string; key: string }[], active: { pack: string; manifest: unknown }[] = []) =>
  ((strings: TemplateStringsArray) => {
    const q = strings.join("?");
    if (q.includes("FROM sources s")) return Promise.resolve(stored);
    if (q.includes("FROM packs LIMIT 1"))
      return Promise.resolve(stored.length || active.length ? [{ "?column?": 1 }] : []);
    if (q.includes("v.status = 'active'")) return Promise.resolve(active);
    throw new Error(`unexpected read: ${q}`);
  }) as unknown as Sql;

const unfinished = () => pack("zz-new", [lic("open", "allowed")], [{ key: "a", license: "open" }]);

test("a database with no packs stored yet loads packs with incomplete cards, and lists them", async () => {
  const g = await gatePacks(stub([]), [unfinished()]);
  expect(g.packs.map((p) => p.manifest.name)).toEqual(["zz-new"]);
  expect(g.incomplete).toHaveLength(1);
  expect(g.incomplete[0]).toMatchObject({ pack: "zz-new", source: "a" });
  expect(g.incomplete[0]!.gaps.length).toBeGreaterThan(0);
});

test("a source new to a database that holds packs is refused with the reason; one already stored is only listed", async () => {
  const other = [{ pack: "zz-old", key: "z" }];
  await expect(gatePacks(stub(other), [unfinished()])).rejects.toThrow(/zz-new\/a: it has no title/);
  const known = await gatePacks(stub([{ pack: "zz-new", key: "a" }]), [unfinished()]);
  expect(known.incomplete).toHaveLength(1);
  expect(known.packs).toHaveLength(1);
  const full = pack("zz-new", [lic("open", "allowed")], [{ key: "a", license: "open", ...fullCard }]);
  expect((await gatePacks(stub(other), [full])).incomplete).toEqual([]);
});

test("a pack that asks for share-alike is held and listed, not crashed, and a town including it waits too", async () => {
  const sa = pack(
    "zz-sa",
    [lic("sa", "allowed", { share_alike: true })],
    [{ key: "a", license: "sa", ...fullCard }],
  );
  const town = pack("zz-town", [], []);
  (town.manifest as { town?: unknown }).town = { includes: [{ pack: "zz-sa", precedence: 1 }] };
  const g = await gatePacks(stub([]), [sa, town]);
  expect(g.packs).toEqual([]);
  expect(g.held.map((h) => h.pack)).toEqual(["zz-sa", "zz-town"]);
  expect(g.held[0]!.reason).toContain("share_alike_reviewed");
});

test("an area pack waits with its held town, and a changed term with a note says both", async () => {
  const sa = pack(
    "zz-sa",
    [lic("sa", "allowed", { share_alike: true })],
    [{ key: "a", license: "sa", ...fullCard }],
  );
  const town = pack("zz-town", [], []);
  (town.manifest as { town?: unknown }).town = {
    id: "xx-yy-testville",
    includes: [{ pack: "zz-sa", precedence: 1 }],
  };
  const area = pack("zz-area", [], []);
  Object.assign(area.manifest, { kind: "area", town_id: "xx-yy-testville" });
  const g = await gatePacks(stub([]), [sa, town, area]);
  expect(g.held.map((h) => h.pack)).toEqual(["zz-sa", "zz-town", "zz-area"]);
  expect(g.packs).toEqual([]);

  const before = pack("zz-b", [lic("open", "allowed")], [{ key: "a", license: "open", ...fullCard }]);
  const after = pack(
    "zz-b",
    [lic("open", "allowed"), lic("closed", "forbidden")],
    [{ key: "a", license: "closed", terms_note: "the maker changed its terms", ...fullCard }],
  );
  const c = await gatePacks(
    stub([{ pack: "zz-b", key: "a" }], [{ pack: "zz-b", manifest: before.manifest }]),
    [after],
  );
  expect(c.changed[0]!.reason).toBe(
    "its terms went from allowed (open) to forbidden (closed): the maker changed its terms",
  );
});

test("a source whose terms move to forbid republishing is named with the reason; the same terms are not", async () => {
  const before = pack("zz-a", [lic("open", "allowed")], [{ key: "a", license: "open", ...fullCard }]);
  const after = pack(
    "zz-a",
    [lic("open", "allowed"), lic("closed", "forbidden")],
    [{ key: "a", license: "closed", ...fullCard }],
  );
  const active = [{ pack: "zz-a", manifest: before.manifest }];
  const stored = [{ pack: "zz-a", key: "a" }];
  const g = await gatePacks(stub(stored, active), [after]);
  expect(g.changed).toEqual([
    { pack: "zz-a", source: "a", reason: "its terms went from allowed (open) to forbidden (closed)" },
  ]);
  expect((await gatePacks(stub(stored, active), [before])).changed).toEqual([]);
  const marked = pack(
    "zz-a",
    [lic("open", "allowed")],
    [{ key: "a", license: "open", private_copy_only: true, terms_note: "terms not confirmed", ...fullCard }],
  );
  expect((await gatePacks(stub(stored, active), [marked])).changed[0]!.reason).toBe(
    "it is marked private copy only: terms not confirmed",
  );
});
