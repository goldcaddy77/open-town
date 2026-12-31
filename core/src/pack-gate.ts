// The gate a sync puts the packs on disk through before anything is stored: a pack that asks for share-alike
// and has not said it was reviewed is held and listed, a source card that is not full is listed (a database
// that holds no packs yet, such as a town rebuilt from its pack folders, loads everything and lists) or refused
// (a source new to a database that already holds packs), and a source whose terms now keep it off a public
// release is named so its published files can be listed.
import type { PackManifest } from "@opentown/contracts";
import type { Sql } from "./db";
import type { LoadedPack } from "./packs";
import { cardGaps, effectiveTerms, termsFindings } from "./terms";

export interface HeldPack {
  pack: string;
  reason: string;
}
export interface IncompleteCard {
  pack: string;
  source: string;
  gaps: string[];
}
export interface TermsChange {
  pack: string;
  source: string;
  /** What changed, in words. */
  reason: string;
}
export interface Gate {
  packs: LoadedPack[];
  held: HeldPack[];
  incomplete: IncompleteCard[];
  changed: TermsChange[];
}

/** Whether a source's facts stay off a public release under this pack version. */
const withheld = (m: PackManifest, key: string) => {
  const s = m.sources.find((x) => x.key === key);
  if (!s) return false;
  const r = effectiveTerms(m.licenses, s).redistribution;
  return r === "forbidden" || r === "no_use" || s.private_copy_only === true;
};

export async function gatePacks(sql: Sql, found: LoadedPack[]): Promise<Gate> {
  const held: HeldPack[] = [];
  const keep = new Map(found.map((p) => [p.manifest.name, p]));
  for (const p of found) {
    const f = termsFindings(p.manifest).held;
    if (f.length) {
      held.push({
        pack: p.manifest.name,
        reason: [...new Set(f.map((h) => `source ${h.source}: ${h.reason}`))].join("; "),
      });
      keep.delete(p.manifest.name);
    }
  }
  // A town that includes a held pack cannot load without it: it waits too, and says why.
  for (let again = true; again; ) {
    again = false;
    for (const p of [...keep.values()])
      for (const inc of p.manifest.town?.includes ?? [])
        if (held.some((h) => h.pack === inc.pack) && keep.delete(p.manifest.name)) {
          held.push({ pack: p.manifest.name, reason: `it includes ${inc.pack}, which is held` });
          again = true;
        }
  }
  // An area pack belongs to a town: while that town waits, so does the area.
  for (const p of [...keep.values()]) {
    const town = p.manifest.kind === "area" ? p.manifest.town_id : undefined;
    const waiting = town && found.find((t) => t.manifest.town?.id === town && !keep.has(t.manifest.name));
    if (waiting && keep.delete(p.manifest.name))
      held.push({ pack: p.manifest.name, reason: `its town ${town} is held with ${waiting.manifest.name}` });
  }
  const packs = found.filter((p) => keep.has(p.manifest.name));

  const stored = await sql<{ pack: string; key: string }[]>`
    SELECT DISTINCT p.name AS pack, s.key FROM sources s JOIN pack_versions v ON v.id = s.pack_version_id
    JOIN packs p ON p.id = v.pack_id`;
  const [any] = await sql`SELECT 1 FROM packs LIMIT 1`;
  const have = new Set(stored.map((s) => `${s.pack}\u0000${s.key}`));
  const incomplete: IncompleteCard[] = [];
  const refusals: string[] = [];
  for (const p of packs)
    for (const s of p.manifest.sources) {
      const gaps = cardGaps(p.manifest, s);
      if (!gaps.length) continue;
      incomplete.push({ pack: p.manifest.name, source: s.key, gaps });
      if (any && !have.has(`${p.manifest.name}\u0000${s.key}`))
        refusals.push(`${p.manifest.name}/${s.key}: ${gaps.join("; ")}`);
    }
  if (refusals.length)
    throw new Error(`a new source needs a full card before it is stored; refused: ${refusals.join(" | ")}`);

  const active = await sql<{ pack: string; manifest: PackManifest }[]>`
    SELECT p.name AS pack, v.manifest FROM pack_versions v JOIN packs p ON p.id = v.pack_id WHERE v.status = 'active'`;
  const before = new Map(active.map((a) => [a.pack, a.manifest]));
  const changed: TermsChange[] = [];
  for (const p of packs) {
    const prior = before.get(p.manifest.name);
    if (!prior) continue;
    for (const s of p.manifest.sources) {
      if (
        !prior.sources.some((x) => x.key === s.key) ||
        !withheld(p.manifest, s.key) ||
        withheld(prior, s.key)
      )
        continue;
      const was = prior.sources.find((x) => x.key === s.key)!;
      const now = effectiveTerms(p.manifest.licenses, s).redistribution;
      const then = effectiveTerms(prior.licenses, was).redistribution;
      changed.push({
        pack: p.manifest.name,
        source: s.key,
        reason:
          (now !== then
            ? `its terms went from ${then} (${was.license}) to ${now} (${s.license})`
            : "it is marked private copy only") + (s.terms_note ? `: ${s.terms_note}` : ""),
      });
    }
  }
  return { packs, held, incomplete, changed };
}
