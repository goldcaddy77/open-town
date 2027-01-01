// The pre-publish canary scan and the index of which blob holds which entity. Every blob a release
// emits is scanned before `live.json` flips: none may name a hidden entity or carry a redacted value.
import type { Sql } from "../db";
import type { Redactor } from "./redactions";

/** The kinds of file a release emits. */
export const ARTIFACT_KINDS = [
  "live",
  "history",
  "past",
  "overview",
  "inspect",
  "timeline",
  "manifest",
  "mesh",
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export interface EmittedBlob {
  kind: ArtifactKind;
  /** sha256 hex of `text`, the blob's name. */
  hash: string;
  text: string;
  /** A binary file's bytes, when the blob is one: `hash` is then the hash of these, and `text` only describes the file for the scan and the entity index. */
  bytes?: Uint8Array;
  /** Entities the blob is about when its text does not name them (a finished mesh holds only its bytes). */
  entityIds?: string[];
}

export interface CanaryHit {
  blob: string;
  kind: ArtifactKind;
  what: "hidden_entity" | "redacted_value";
  detail: string;
}

export class CanaryLeakError extends Error {
  constructor(readonly hits: CanaryHit[]) {
    super(
      `publish stopped: ${hits.length} leak(s) in the files to write: ${hits
        .slice(0, 5)
        .map((h) => `${h.kind} ${h.blob.slice(0, 12)} ${h.what} ${h.detail}`)
        .join("; ")}`,
    );
    this.name = "CanaryLeakError";
  }
}

/** Every redacted value and hidden entity id found in the blobs. Empty when clean. */
export function canaryHits(
  blobs: EmittedBlob[],
  opts: { hiddenIds: Iterable<string>; hiddenKeys?: Iterable<string>; redactor?: Redactor },
): CanaryHit[] {
  const hidden = [...opts.hiddenIds].map((i) => i.toLowerCase());
  // `kind:stable_key` inside a longer name (`building:123:service_drop`), but not inside `building:1234`.
  const refs = [...(opts.hiddenKeys ?? [])].map((k) => ({
    ref: k,
    re: new RegExp(
      `(?<![A-Za-z0-9_-])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`,
    ),
  }));
  const hits: CanaryHit[] = [];
  for (const b of blobs) {
    const lower = hidden.length ? b.text.toLowerCase() : "";
    for (const id of hidden)
      if (lower.includes(id) || b.entityIds?.some((e) => e.toLowerCase() === id))
        hits.push({ blob: b.hash, kind: b.kind, what: "hidden_entity", detail: id });
    if (refs.length) {
      const low = b.text.toLowerCase();
      for (const r of refs)
        if (r.re.test(low)) hits.push({ blob: b.hash, kind: b.kind, what: "hidden_entity", detail: r.ref });
    }
    if (opts.redactor?.size)
      for (const scope of new Set(opts.redactor.scan(JSON.parse(b.text))))
        hits.push({ blob: b.hash, kind: b.kind, what: "redacted_value", detail: scope });
  }
  return hits;
}

/** Throws a CanaryLeakError on any hit, so a publish that calls it before flipping `live.json` cannot go out leaking. */
export function runCanaryScan(
  blobs: EmittedBlob[],
  opts: { hiddenIds: Iterable<string>; hiddenKeys?: Iterable<string>; redactor?: Redactor },
): void {
  const hits = canaryHits(blobs, opts);
  if (hits.length) throw new CanaryLeakError(hits);
}

/** `kind:stable_key` as a file names a thing without its id (`building:<key>:service_drop`, or a key in a quality list). */
const KEY_REF = /(?<![A-Za-z0-9_-])([a-z][a-z_]*):([A-Za-z0-9_.-]+)/g;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Records which of the town's entities each blob holds. A blob already indexed keeps its earlier `min_seq`. */
export async function recordArtifactEntities(
  sql: Sql,
  townId: string,
  blobs: EmittedBlob[],
  minSeq: bigint | number | string,
): Promise<number> {
  const found = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const b of blobs) {
    for (const id of [...(b.text.match(UUID) ?? []), ...(b.entityIds ?? [])].map((i) => i.toLowerCase())) {
      all.add(id);
      let s = found.get(id);
      if (!s) found.set(id, (s = new Set()));
      s.add(`${b.hash}\u0000${b.kind}`);
    }
  }
  // A file that names a thing only by its key still holds it: a home hidden later takes that file off the site too.
  const pairs = new Map<string, Set<string>>();
  for (const b of blobs)
    for (const m of b.text.matchAll(KEY_REF)) {
      const ref = `${m[1]}\u0000${m[2]}`;
      let s = pairs.get(ref);
      if (!s) pairs.set(ref, (s = new Set()));
      s.add(`${b.hash}\u0000${b.kind}`);
    }
  const refs = [...pairs.keys()];
  for (let i = 0; i < refs.length; i += 5000) {
    const part = refs.slice(i, i + 5000).map((r) => r.split("\u0000") as [string, string]);
    for (const r of await sql<
      { id: string; kind: string; stable_key: string }[]
    >`SELECT e.id, e.kind, e.stable_key
      FROM entities e JOIN unnest(${part.map((x) => x[0])}::text[], ${part.map((x) => x[1])}::text[]) AS t(k, s)
        ON e.kind = t.k AND e.stable_key = t.s WHERE e.town_id = ${townId}`) {
      const id = r.id.toLowerCase();
      all.add(id);
      let s = found.get(id);
      if (!s) found.set(id, (s = new Set()));
      for (const w of pairs.get(`${r.kind}\u0000${r.stable_key}`) ?? []) s.add(w);
    }
  }
  const ids = [...all];
  const mine = new Set<string>();
  for (let i = 0; i < ids.length; i += 5000)
    for (const r of await sql<{ id: string }[]>`SELECT id FROM entities WHERE town_id = ${townId}
      AND id = ANY(${ids.slice(i, i + 5000)}::uuid[])`)
      mine.add(r.id);
  const rows: { h: string; e: string; k: string }[] = [];
  for (const [id, where] of found)
    if (mine.has(id))
      for (const w of where) rows.push({ e: id, h: w.split("\u0000")[0]!, k: w.split("\u0000")[1]! });
  for (let i = 0; i < rows.length; i += 5000) {
    const part = rows.slice(i, i + 5000);
    await sql`INSERT INTO artifact_entities (blob_hash, entity_id, artifact_kind, min_seq)
      SELECT h, e::uuid, k, ${String(minSeq)}::bigint FROM unnest(${part.map((r) => r.h)}::text[],
        ${part.map((r) => r.e)}::text[], ${part.map((r) => r.k)}::text[]) AS t(h, e, k)
      ON CONFLICT (blob_hash, entity_id, artifact_kind) DO UPDATE SET min_seq = LEAST(artifact_entities.min_seq, EXCLUDED.min_seq)`;
  }
  return rows.length;
}

/** The exact blob hashes, sorted and without repeats, that hold any of these entities. */
export async function blobHashesFor(sql: Sql, entityIds: string[]): Promise<string[]> {
  if (!entityIds.length) return [];
  const rows = await sql<{ blob_hash: string }[]>`SELECT DISTINCT blob_hash FROM artifact_entities
    WHERE entity_id = ANY(${entityIds}::uuid[]) ORDER BY blob_hash`;
  return rows.map((r) => r.blob_hash).sort();
}
