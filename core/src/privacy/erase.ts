// Two ways to take a fact away. `retract` is routine (a pack drops or updates a value): the claim
// stays in the past, visible to any replay before its retraction. `erase` is for a privacy request, a
// withdrawn licence or a bad claim: the claim and everything derived from it is deleted for good, only a
// keyed hash of it is kept so a re-import cannot bring it back, and the blobs that held it are listed.
import type { Sql } from "../db";
import { createWorldEvent } from "../db/intervals";
import { blobHashesFor } from "./canary";
import {
  ADDRESS_KEY,
  canonicalValue,
  claimsReadAs,
  jsonHoldsAddress,
  normalizeAddress,
  normalizeText,
} from "./normalize";
import { canon, RedactionKeyMissing, redactionHmac, redactionKey, type ScopeRule } from "./redactions";

export interface RetractResult {
  seq: string;
  retracted: number;
}

/** Closes claims at a new world event. They stay in every state of the town before it. */
export async function retractClaims(
  sql: Sql,
  opts: { townId: string; claimIds: string[]; reason: string },
): Promise<RetractResult> {
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    // Nothing to close means no world event: ids already retracted, legacy or in another town change nothing.
    const [any] = await t<{ n: number }[]>`SELECT count(*)::int AS n FROM claims c
      JOIN entities e ON e.id = c.entity_id AND e.town_id = ${opts.townId}
      WHERE c.id = ANY(${opts.claimIds}::uuid[]) AND c.asserted_seq IS NOT NULL`;
    if (!any!.n) return { seq: "0", retracted: 0 };
    const seq = await createWorldEvent(t, { townId: opts.townId, kind: "correction", title: "retraction" });
    const r = await t`INSERT INTO claim_retractions (claim_id, retracted_seq, reason)
      SELECT c.id, ${seq}::bigint, ${opts.reason} FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${opts.townId}
      WHERE c.id = ANY(${opts.claimIds}::uuid[]) AND c.asserted_seq IS NOT NULL
      ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason, pack_version_id = NULL
        WHERE EXISTS (SELECT 1 FROM pack_versions pv WHERE pv.id = claim_retractions.pack_version_id AND pv.status = 'revoked')`;
    return { seq, retracted: r.count };
  }) as Promise<RetractResult>;
}

export type EraseTarget =
  | { kind: "claim"; claimId: string }
  /** Every claim of this key holding this value. */
  | { kind: "claim_key"; key: string; value: unknown }
  /** Every claim holding this address, however it was written. */
  | { kind: "address"; address: string }
  /** The entity a source issued this id for: all its claims, outlines and links. */
  | { kind: "alias"; namespace: string; externalId: string };

export interface EraseResult {
  claims: number;
  geometryClaims: number;
  links: number;
  entityIds: string[];
  /** Hashes of every published blob that held an affected entity, sorted, no repeats. */
  hashes: string[];
}

/** The file `erase` writes and the live-site purge reads. */
export const purgeManifest = (hashes: string[]): string =>
  `${JSON.stringify({ hashes: [...new Set(hashes)].sort() }, null, 2)}\n`;

const ADDRESS_SQL = ADDRESS_KEY.source;

/** The address claims of a town's entities that read as the normalized address `want`, and the entities holding them. */
export async function claimsReadingAddress(
  t: Sql,
  townId: string,
  want: string,
): Promise<{ claimIds: string[]; entities: Set<string> }> {
  const addressClaims = await t<
    { id: string; entity_id: string; key: string; value: unknown }[]
  >`SELECT c.id, c.entity_id, c.key, c.value
    FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId}
    WHERE c.key ~* ${ADDRESS_SQL}`;
  const byEntity = new Map<string, { id: string; entity_id: string; key: string; value: unknown }[]>();
  for (const c of addressClaims) {
    const list = byEntity.get(c.entity_id) ?? [];
    list.push(c);
    byEntity.set(c.entity_id, list);
  }
  const claimIds: string[] = [];
  const entities = new Set<string>();
  for (const [entity, cs] of byEntity) {
    // A point is the address when its label, or any one number of its range with the street, reads as it.
    if (!claimsReadAs(want, cs)) continue;
    for (const c of cs) claimIds.push(c.id);
    entities.add(entity);
  }
  return { claimIds, entities };
}

/** The entities a source issued this id for (a source id is stored with its layer in front, so the id alone or with the layer names it), and the alias rows that say so. */
export async function entitiesNamedByAlias(
  t: Sql,
  townId: string,
  namespace: string,
  externalId: string,
): Promise<{ entities: Set<string>; aliases: { id: string; entity_id: string }[] }> {
  const named = (ns: string, ext: string | null) =>
    ext !== null &&
    normalizeText(ns) === normalizeText(namespace) &&
    (normalizeText(ext) === normalizeText(externalId) ||
      (ext.includes("/") && normalizeText(ext.slice(ext.indexOf("/") + 1)) === normalizeText(externalId)));
  const aliases = await t<
    { id: string; entity_id: string; source_namespace: string; external_id: string }[]
  >`SELECT a.id, a.entity_id,
      a.source_namespace, a.external_id FROM entity_aliases a JOIN entities e ON e.id = a.entity_id AND e.town_id = ${townId}`;
  const hit = aliases.filter((a) => named(a.source_namespace, a.external_id));
  const entities = new Set(hit.map((a) => a.entity_id));
  // Layers that never conflate leave no alias: the claims and outlines carry the source id themselves.
  const ext = normalizeText(externalId);
  const tail = ext.replace(/[\\%_]/g, "\\$&");
  for (const tbl of ["claims", "geometry_claims"] as const)
    for (const r of await t<
      { entity_id: string; source_namespace: string; external_id: string }[]
    >`SELECT x.entity_id, x.source_namespace, x.external_id FROM ${t(tbl)} x
        JOIN entities e ON e.id = x.entity_id AND e.town_id = ${townId}
        WHERE x.external_id IS NOT NULL AND x.source_namespace IS NOT NULL AND (lower(x.external_id) = lower(${ext})
          OR lower(x.external_id) LIKE '%/' || lower(${tail}))`)
      if (named(r.source_namespace, r.external_id)) entities.add(r.entity_id);
  return { entities, aliases: hit.map((a) => ({ id: a.id, entity_id: a.entity_id })) };
}

/** Kinds of entity that are a home or hold one: erase refuses them, `hide` keeps them. */
export const HOME_KINDS = ["home", "building", "address"] as const;

/** Thrown when erase is asked for a home, a building or an address. Nothing was deleted. */
export class EraseRefusedError extends Error {
  constructor(what: string) {
    super(
      `erase refuses ${what}: a home is hidden, never erased. Use \`opentown hide\` (and \`opentown show\` to undo it).`,
    );
    this.name = "EraseRefusedError";
  }
}

/** Deletes a fact for good. Needs the redaction key: a hash is all that is kept. */
export async function eraseTarget(
  sql: Sql,
  opts: {
    townId: string;
    target: EraseTarget;
    reason: string;
    key?: string;
    /** Lets a test erase an address or a home to prove the ingest block. No command sets it: a home is hidden, never erased. */
    includingHomes?: boolean;
  },
): Promise<EraseResult> {
  const { townId, target } = opts;
  if (target.kind === "address" && !opts.includingHomes) throw new EraseRefusedError("an address");
  const key = opts.key ?? redactionKey();
  const needKey = () => {
    if (!key) throw new RedactionKeyMissing("erase keeps only a keyed hash of what it removes");
    return key;
  };
  // An alias may name a home, which is refused whatever the key: its key is asked for once that is settled.
  if (target.kind !== "alias") needKey();
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    // The one door through the append-only triggers, shut again when this transaction ends.
    await t`SELECT set_config('opentown.erasing', 'on', true)`;
    let scope: ScopeRule;
    let canonical: string;
    let roots: string[] = [];
    let geoRoots: string[] = [];
    let linkRoots: string[] = [];
    const entities = new Set<string>();
    const claimsMatching = async (exact: string | null, pattern: string | null) =>
      t<
        { id: string; entity_id: string; key: string; value: unknown }[]
      >`SELECT c.id, c.entity_id, c.key, c.value
        FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId}
        WHERE (${exact}::text IS NULL OR c.key = ${exact}) AND (${pattern}::text IS NULL OR c.key ~* ${pattern})`;
    if (target.kind === "claim") {
      const [c] = await t<
        { id: string; entity_id: string; key: string; value: unknown }[]
      >`SELECT c.id, c.entity_id, c.key, c.value
        FROM claims c JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId} WHERE c.id = ${target.claimId}`;
      if (!c) throw new Error(`no claim ${target.claimId} in town ${townId}`);
      scope = "claim_key";
      canonical = canon.claim_at(c.entity_id, c.key, c.value);
      // The redaction covers the value on this entity, so every claim holding it goes, not only the one named.
      const want = canonicalValue(c.value);
      roots = (
        await t<
          { id: string; value: unknown }[]
        >`SELECT id, value FROM claims WHERE entity_id = ${c.entity_id} AND key = ${c.key}`
      )
        .filter((x) => canonicalValue(x.value) === want)
        .map((x) => x.id);
      entities.add(c.entity_id);
    } else if (target.kind === "claim_key") {
      scope = "claim_key";
      canonical = canon.claim_key(target.key, target.value);
      const want = canonicalValue(target.value);
      for (const c of (await claimsMatching(target.key, null)).filter(
        (x) => canonicalValue(x.value) === want,
      )) {
        roots.push(c.id);
        entities.add(c.entity_id);
      }
    } else if (target.kind === "address") {
      scope = "address_key";
      canonical = canon.address_key(target.address);
      const want = normalizeAddress(target.address);
      const found = await claimsReadingAddress(t, townId, want);
      roots.push(...found.claimIds);
      for (const e of found.entities) entities.add(e);
      // A value composed from address points (a building's homes) holds the address too, whatever it was derived from.
      for (const c of await claimsMatching("homes", null))
        if (jsonHoldsAddress(want, c.value)) {
          roots.push(c.id);
          entities.add(c.entity_id);
        }
    } else {
      scope = "alias";
      canonical = canon.alias(target.namespace, target.externalId);
      const named = await entitiesNamedByAlias(t, townId, target.namespace, target.externalId);
      const hit = named.aliases;
      for (const e of named.entities) entities.add(e);
      if (!opts.includingHomes && entities.size) {
        const homes = await t<{ kind: string }[]>`SELECT DISTINCT kind FROM entities
          WHERE id = ANY(${[...entities]}::uuid[]) AND kind IN ${t([...HOME_KINDS])}`;
        if (homes.length) throw new EraseRefusedError(`a ${homes.map((h) => h.kind).sort()[0]}`);
      }
      needKey();
      const ids = [...entities];
      if (ids.length) {
        roots = (await t<{ id: string }[]>`SELECT id FROM claims WHERE entity_id = ANY(${ids}::uuid[])`).map(
          (r) => r.id,
        );
        geoRoots = (
          await t<{ id: string }[]>`SELECT id FROM geometry_claims WHERE entity_id = ANY(${ids}::uuid[])`
        ).map((r) => r.id);
        linkRoots = (
          await t<
            { id: string }[]
          >`SELECT id FROM entity_links WHERE from_entity_id = ANY(${ids}::uuid[]) OR to_entity_id = ANY(${ids}::uuid[])`
        ).map((r) => r.id);
        await t`UPDATE entity_aliases SET detached_at = now(), detach_reason = 'erased'
          WHERE id = ANY(${hit.map((a) => a.id)}::uuid[]) AND detached_at IS NULL`;
      }
    }
    // Everything derived from a root, by whatever depth. The CYCLE clause stops a loop of derivations.
    const below = roots.length
      ? await t<{ claim_id: string }[]>`WITH RECURSIVE walk(claim_id) AS (
          SELECT child_claim_id FROM claim_derivations WHERE parent_claim_id = ANY(${roots}::uuid[])
          UNION ALL
          SELECT d.child_claim_id FROM claim_derivations d JOIN walk w ON d.parent_claim_id = w.claim_id
        ) CYCLE claim_id SET is_cycle USING path
        SELECT DISTINCT claim_id FROM walk WHERE NOT is_cycle`
      : [];
    const claimIds = [...new Set([...roots, ...below.map((r) => r.claim_id)])];
    if (claimIds.length)
      for (const r of await t<
        { entity_id: string }[]
      >`SELECT DISTINCT entity_id FROM claims WHERE id = ANY(${claimIds}::uuid[])`)
        entities.add(r.entity_id);
    if (geoRoots.length || linkRoots.length)
      for (const r of await t<
        { entity_id: string }[]
      >`SELECT entity_id FROM geometry_claims WHERE id = ANY(${geoRoots}::uuid[])
        UNION SELECT from_entity_id FROM entity_links WHERE id = ANY(${linkRoots}::uuid[])
        UNION SELECT to_entity_id FROM entity_links WHERE id = ANY(${linkRoots}::uuid[])`)
        entities.add(r.entity_id);
    const entityIds = [...entities].sort();
    // Read before anything goes: which published blobs held these entities.
    const hashes = await blobHashesFor(t, entityIds);
    if (claimIds.length) {
      await t`DELETE FROM resolved WHERE claim_id = ANY(${claimIds}::uuid[])`;
      await t`DELETE FROM resolution_pins WHERE claim_id = ANY(${claimIds}::uuid[])`;
      await t`DELETE FROM claims WHERE id = ANY(${claimIds}::uuid[])`;
    }
    if (geoRoots.length) {
      await t`DELETE FROM resolved_geometry WHERE geometry_claim_id = ANY(${geoRoots}::uuid[])`;
      await t`DELETE FROM geometry_claims WHERE id = ANY(${geoRoots}::uuid[])`;
    }
    if (linkRoots.length) await t`DELETE FROM entity_links WHERE id = ANY(${linkRoots}::uuid[])`;
    await t`INSERT INTO claim_redactions (town_id, value_hmac, scope_rule, reason)
      VALUES (${townId}, ${redactionHmac(needKey(), scope, canonical)}, ${scope}, ${opts.reason})
      ON CONFLICT (town_id, scope_rule, value_hmac) DO UPDATE SET erased_at = now()`;
    return {
      claims: claimIds.length,
      geometryClaims: geoRoots.length,
      links: linkRoots.length,
      entityIds,
      hashes,
    };
  }) as Promise<EraseResult>;
}
