// What each source may be used for, and who made it. Pure rules first (a pack on its own), then the
// database reads that turn them into the set of sources a public release must leave out.
//
//   no_use           refused: the terms bar using the source at all
//   forbidden        loads; a private copy shows it, a public release carries none of its facts
//   unconfirmed      loads and is tagged; `private_copy_only` on its source keeps it off a public release
//   with_attribution, allowed   published
//
// A license that asks for share-alike is held until the pack says it was reviewed. A source made from
// others takes the strictest of its own license and theirs, and credits every maker that asks for it.

import type { License, MadeFrom, PackManifest, Redistribution, Source } from "@opentown/contracts";
import { REDISTRIBUTION } from "@opentown/contracts";
import type { Sql } from "./db";

/** Loosest first: the index is how strict a term is. */
const STRICTNESS = (r: string): number => REDISTRIBUTION.indexOf(r as Redistribution);
export const strictest = (a: Redistribution, b: Redistribution): Redistribution =>
  STRICTNESS(a) >= STRICTNESS(b) ? a : b;

export interface EffectiveTerms {
  redistribution: Redistribution;
  shareAlike: boolean;
  /** The licenses that count, the source's own first. */
  licenses: string[];
  /** The license that sets `redistribution`: the source's own unless a stricter one it was made from wins. Undefined when none is defined. */
  winner?: License;
  /** Every maker whose license asks to be credited, once each, the source's own publisher first. */
  credits: { publisher: string; title?: string; license: string }[];
}

const needsCredit = (l: License) => l.attribution_required || l.redistribution === "with_attribution";

/**
 * The terms that hold for one source of a pack: the strictest redistribution among its own license and the
 * licenses of what it was made from, share-alike if any asks for it, and every maker that must be credited.
 * A license the pack does not define counts as `unconfirmed` (the manifest refuses one, so this is only a fallback).
 */
export function effectiveTerms(
  licenses: License[],
  source: Pick<Source, "license" | "publisher" | "title" | "made_from">,
  known?: (id: string) => License | undefined,
): EffectiveTerms {
  const find = (id: string) => licenses.find((l) => l.id === id) ?? known?.(id);
  const own = find(source.license);
  let redistribution: Redistribution = own?.redistribution ?? "unconfirmed";
  let winner = own;
  let shareAlike = own?.share_alike ?? false;
  const used = [source.license];
  const credits: EffectiveTerms["credits"] = [];
  if (!own || needsCredit(own))
    credits.push({ publisher: source.publisher, title: source.title, license: source.license });
  const seen = new Set(credits.map((c) => `${c.publisher}\u0000${c.title ?? ""}`));
  for (const m of source.made_from ?? []) {
    const l = find(m.license);
    const next = l?.redistribution ?? "unconfirmed";
    if (STRICTNESS(next) > STRICTNESS(redistribution)) winner = l;
    redistribution = strictest(redistribution, next);
    shareAlike ||= l?.share_alike ?? false;
    if (!used.includes(m.license)) used.push(m.license);
    const k = `${m.publisher}\u0000${m.title}`;
    if ((!l || needsCredit(l)) && !seen.has(k)) {
      seen.add(k);
      credits.push({ publisher: m.publisher, title: m.title, license: m.license });
    }
  }
  return { redistribution, shareAlike, licenses: used, credits, ...(winner ? { winner } : {}) };
}

/** Why a source card is not full, one reason each. Empty when it names everything the card must. */
export function cardGaps(
  manifest: PackManifest,
  s: Source,
  known?: (id: string) => License | undefined,
): string[] {
  const gaps: string[] = [];
  if (!s.publisher.trim()) gaps.push("it does not name who made it (publisher)");
  if (!s.title?.trim()) gaps.push("it has no title");
  if (!s.url && !s.no_link_reason)
    gaps.push("it has neither a link (url) nor a reason there is none (no_link_reason)");
  const lic = manifest.licenses.find((l) => l.id === s.license) ?? known?.(s.license);
  if (!lic?.url) gaps.push(`its license ${s.license} has no link to its terms (url)`);
  if (!s.source_date)
    gaps.push("it has no date: write the true date (YYYY-MM-DD) or the word unknown (source_date)");
  if (!s.original_sha256 && !s.no_original_reason)
    gaps.push(
      "it has neither the hash of the saved original (original_sha256) nor a reason there is none (no_original_reason)",
    );
  return gaps;
}

export interface TermsFinding {
  source: string;
  reason: string;
}

/**
 * What a pack's licenses say about loading it. `refused`: a source whose terms bar using it at all. `held`: a
 * license that asks for share-alike and has not been reviewed (the pack says so in `share_alike_reviewed`).
 */
export function termsFindings(
  manifest: PackManifest,
  known?: (id: string) => License | undefined,
): { refused: TermsFinding[]; held: TermsFinding[] } {
  const refused: TermsFinding[] = [];
  const held: TermsFinding[] = [];
  for (const s of manifest.sources) {
    const t = effectiveTerms(manifest.licenses, s, known);
    if (t.redistribution === "no_use")
      refused.push({
        source: s.key,
        reason: `the terms of ${t.licenses.join(", ")} bar using it at all`,
      });
    for (const id of t.licenses) {
      const l = manifest.licenses.find((x) => x.id === id) ?? known?.(id);
      if (l?.share_alike && !l.share_alike_reviewed)
        held.push({
          source: s.key,
          reason: `license ${id} asks for share-alike and the pack does not say it was reviewed (share_alike_reviewed)`,
        });
    }
  }
  return { refused, held };
}

/** Why a license id cannot take these terms when the database already holds it with other ones; null when nothing changes. */
export function licenseChange(
  prior: Pick<License, "id" | "redistribution" | "attribution_required" | "share_alike">,
  next: Pick<License, "id" | "redistribution" | "attribution_required" | "share_alike">,
): string | null {
  const changed: string[] = [];
  if (prior.redistribution !== next.redistribution)
    changed.push(`redistribution ${prior.redistribution} to ${next.redistribution}`);
  if (prior.attribution_required !== next.attribution_required)
    changed.push(`attribution_required ${prior.attribution_required} to ${next.attribution_required}`);
  if (prior.share_alike !== next.share_alike)
    changed.push(`share_alike ${prior.share_alike} to ${next.share_alike}`);
  return changed.length
    ? `license ${next.id} is already stored with other terms (${changed.join("; ")}); a source whose terms changed names a new license id`
    : null;
}

// ---- The sources a public release leaves out ----

export interface StandingSource {
  id: string;
  key: string;
  pack: string;
  /** From this source's own version, strictest of its license and what it was made from. */
  redistribution: Redistribution;
  /** Whether this row belongs to the pack's active version in the town. */
  active: boolean;
  /** `private_copy_only` on the same key in the pack's active version; the other versions do not count. */
  privateOnly: boolean;
}

/** One group is one pack's source key: every standing version of it. */
interface Group {
  pack: string;
  key: string;
  rows: StandingSource[];
}

/** Forbidden in any standing version of the pack, or marked private copy only in its active one. */
export const groupWithheld = (g: Group) =>
  g.rows.some((r) => r.redistribution === "forbidden" || r.redistribution === "no_use") ||
  g.rows.some((r) => r.active && r.privateOnly);

/**
 * The name a source goes by on published facts: its key, or `pack:key` where two packs hold the same key and
 * one of them is withheld and the other is not (so withholding one never silences the other).
 */
export function sourceRefs(rows: StandingSource[]): Map<string, string> {
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const k = `${r.pack}\u0000${r.key}`;
    const g = groups.get(k) ?? { pack: r.pack, key: r.key, rows: [] };
    g.rows.push(r);
    groups.set(k, g);
  }
  const byKey = new Map<string, Group[]>();
  for (const g of groups.values()) byKey.set(g.key, [...(byKey.get(g.key) ?? []), g]);
  const refs = new Map<string, string>();
  for (const g of groups.values()) {
    const differs = byKey.get(g.key)!.some((o) => o !== g && groupWithheld(o) !== groupWithheld(g));
    for (const r of g.rows) refs.set(r.id, differs ? `${g.pack}:${g.key}` : g.key);
  }
  return refs;
}

export interface Withheld {
  /** Source ref by source row id. */
  refs: Map<string, string>;
  /** Refs a public release carries no fact of. */
  refSet: Set<string>;
  /** Source row ids whose facts may not be published. */
  ids: Set<string>;
}

/** What a release of this kind leaves out. A private copy leaves nothing out of what it was told it may keep. */
export function withheldOf(rows: StandingSource[], copy: "public" | "private" = "public"): Withheld {
  const refs = sourceRefs(rows);
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const k = `${r.pack}\u0000${r.key}`;
    const g = groups.get(k) ?? { pack: r.pack, key: r.key, rows: [] };
    g.rows.push(r);
    groups.set(k, g);
  }
  const refSet = new Set<string>();
  const ids = new Set<string>();
  if (copy === "public")
    for (const g of groups.values())
      if (groupWithheld(g))
        for (const r of g.rows) {
          ids.add(r.id);
          refSet.add(refs.get(r.id)!);
        }
  return { refs, refSet, ids };
}

/** A lookup for the one license row a source is stored under, for a manifest that predates the rule that a pack defines what it cites. */
export const storedLicense =
  (l: License) =>
  (id: string): License | undefined =>
    id === l.id ? l : undefined;

/** Every source of the town's enabled packs in a standing (not revoked) version, with the terms its manifest gives it. */
export async function standingSources(sql: Sql, townId: string): Promise<StandingSource[]> {
  const rows = await sql<
    {
      id: string;
      key: string;
      pack: string;
      active: boolean;
      manifest: PackManifest;
      active_manifest: PackManifest;
      redistribution: Redistribution;
      license: License;
    }[]
  >`SELECT s.id, s.key, p.name AS pack, sv.id = tp.active_version_id AS active, sv.manifest,
      av.manifest AS active_manifest, l.redistribution,
      jsonb_build_object('id', l.id, 'name', l.name, 'url', l.url, 'attribution_required', l.attribution_required,
        'share_alike', l.share_alike, 'redistribution', l.redistribution) AS license
    FROM sources s JOIN licenses l ON l.id = s.license_id
    JOIN pack_versions sv ON sv.id = s.pack_version_id AND sv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = sv.pack_id AND tp.enabled
    JOIN packs p ON p.id = sv.pack_id
    JOIN pack_versions av ON av.id = tp.active_version_id`;
  return rows.map((r) => {
    const own = r.manifest.sources.find((s) => s.key === r.key);
    const redistribution = own
      ? strictest(
          r.redistribution,
          effectiveTerms(r.manifest.licenses, own, storedLicense(r.license)).redistribution,
        )
      : r.redistribution;
    const mark = r.active_manifest.sources.find((s) => s.key === r.key)?.private_copy_only === true;
    return { id: r.id, key: r.key, pack: r.pack, active: r.active, redistribution, privateOnly: mark };
  });
}

export type { MadeFrom };

// ---- The packs on disk, read for what the terms say ----

export interface TermsLine {
  pack: string;
  source: string;
  license: string;
  redistribution: Redistribution;
  /** What the person reading the list should know, in a few words: unconfirmed, private copy only, held, an unfinished card. */
  tags: string[];
}

/** Every source of every pack, with its effective terms and tags. A pack that must be held says why. */
export function termsReport(packs: { manifest: PackManifest }[]): TermsLine[] {
  const out: TermsLine[] = [];
  for (const { manifest } of packs) {
    const held = new Set(termsFindings(manifest).held.map((h) => h.source));
    for (const s of manifest.sources) {
      const t = effectiveTerms(manifest.licenses, s);
      const tags: string[] = [];
      if (t.redistribution === "unconfirmed") tags.push("terms not confirmed");
      if (t.redistribution === "forbidden") tags.push("no public release");
      if (s.private_copy_only) tags.push("private copy only");
      if (held.has(s.key)) tags.push("held: share-alike not reviewed");
      if (cardGaps(manifest, s).length) tags.push("card incomplete");
      out.push({
        pack: manifest.name,
        source: s.key,
        license: t.licenses.join(" + "),
        redistribution: t.redistribution,
        tags,
      });
    }
  }
  return out;
}

export function formatTerms(lines: TermsLine[]): string {
  return lines
    .map(
      (l) =>
        `${l.pack}/${l.source}  ${l.license}  ${l.redistribution}${l.tags.length ? `  (${l.tags.join(", ")})` : ""}`,
    )
    .join("\n");
}

/**
 * The names a published blob may have: the release writes `.bin` for the pyramid's overview and past files and
 * for its binary chunk files (kind `live`, the same kind a JSON chunk has), and `.json` for everything else, so a
 * `live` file is named both ways and only the one that exists is a file.
 */
export function blobFileNames(hash: string, kind: string): string[] {
  const at = (ext: string) => `data/blobs/${hash}.${ext}`;
  if (kind === "overview" || kind === "past") return [at("bin")];
  if (kind === "live") return [at("json"), at("bin")];
  return [at("json")];
}

/**
 * Every published file a source's facts are in, from the index of which blob holds which entity: the entities
 * that carry a claim or an outline from any version of the pack's source, and every claim derived from those by
 * whatever depth (the estimates and derived values on a building come from the cards and rolls beneath them).
 * Nothing about the source is deleted. Run when terms change, not on a timer.
 */
export async function publishedFilesOf(sql: Sql, packName: string, sourceKey: string): Promise<string[]> {
  const rows = await sql<{ blob_hash: string; artifact_kind: string }[]>`
    WITH RECURSIVE src AS (
      SELECT s.id FROM sources s JOIN pack_versions v ON v.id = s.pack_version_id
      JOIN packs p ON p.id = v.pack_id WHERE p.name = ${packName} AND s.key = ${sourceKey}),
    walk(claim_id) AS (
      SELECT c.id FROM claims c WHERE c.source_id IN (SELECT id FROM src)
      UNION
      SELECT d.child_claim_id FROM claim_derivations d JOIN walk w ON d.parent_claim_id = w.claim_id),
    ents AS (
      SELECT c.entity_id FROM claims c JOIN walk ON walk.claim_id = c.id
      UNION
      SELECT g.entity_id FROM geometry_claims g WHERE g.source_id IN (SELECT id FROM src))
    SELECT DISTINCT a.blob_hash, a.artifact_kind FROM artifact_entities a JOIN ents ON ents.entity_id = a.entity_id
    ORDER BY a.blob_hash, a.artifact_kind`;
  return [...new Set(rows.flatMap((r) => blobFileNames(r.blob_hash, r.artifact_kind)))];
}
