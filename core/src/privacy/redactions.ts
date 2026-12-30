// What an erasure leaves behind, and the check every later ingest and publish makes against it. A value
// is never stored: only HMAC-SHA256 (keyed by the environment secret) of its canonical form and the
// rule that scopes it. Without the key a town that has redactions cannot ingest, publish or erase.
import { createHmac } from "node:crypto";
import type { Sql } from "../db";
import {
  ADDRESS_KEY,
  addressForms,
  addressVariants,
  canonicalValue,
  normalizeAddress,
  normalizeText,
} from "./normalize";

export const SCOPE_RULES = ["alias", "address_key", "claim_key"] as const;
export type ScopeRule = (typeof SCOPE_RULES)[number];

export const REDACTION_KEY_ENV = "OPENTOWN_REDACTION_KEY";

export class RedactionKeyMissing extends Error {
  constructor(why: string) {
    super(`${REDACTION_KEY_ENV} is not set: ${why}. Set it to the redaction secret and run again.`);
  }
}

export const redactionKey = (): string | undefined => process.env[REDACTION_KEY_ENV] || undefined;

/** The canonical text each scope hashes. */
export const canon = {
  alias: (namespace: string, externalId: string) =>
    `${normalizeText(namespace)}\u0000${normalizeText(externalId)}`,
  address_key: (address: string) => normalizeAddress(address),
  claim_key: (key: string, value: unknown) => `${key}\u0000${canonicalValue(value)}`,
  /** One claim's value on one entity (a single-claim erase): the same value elsewhere stays. */
  claim_at: (entityId: string, key: string, value: unknown) =>
    `entity:${entityId.toLowerCase()}\u0000${key}\u0000${canonicalValue(value)}`,
};

/** HMAC-SHA256, hex, over the scope and the canonical value. */
export const redactionHmac = (key: string, scope: ScopeRule, canonical: string): string =>
  createHmac("sha256", key).update(`${scope}\u0000${canonical}`).digest("hex");

export interface RedactionRow {
  scope_rule: ScopeRule;
  value_hmac: string;
}

export class Redactor {
  private readonly by = new Map<ScopeRule, Set<string>>();
  constructor(
    rows: RedactionRow[],
    private readonly key: string | undefined,
    /** Source namespaces an alias may have been issued under, for the publish scan. */
    private readonly namespaces: string[] = [],
  ) {
    if (rows.length && !key) throw new RedactionKeyMissing("this town has redactions");
    for (const r of rows) {
      let s = this.by.get(r.scope_rule);
      if (!s) this.by.set(r.scope_rule, (s = new Set()));
      s.add(r.value_hmac);
    }
  }
  get size(): number {
    let n = 0;
    for (const s of this.by.values()) n += s.size;
    return n;
  }
  private has(scope: ScopeRule, canonical: string): boolean {
    const s = this.by.get(scope);
    return !!s && !!this.key && s.has(redactionHmac(this.key, scope, canonical));
  }
  aliasBlocked = (ns: string, id: string) => this.has("alias", canon.alias(ns, id));
  // A joined label ("11-13 Main Street") is blocked when any one of its numbers was erased.
  addressBlocked = (text: string) =>
    addressVariants(text).some((v) => this.has("address_key", canon.address_key(v)));
  /** An address point whose label, or any home number of it with its street, was erased. */
  addressPointBlocked = (label: string | null, numberLabel: string | null, street: string | null) =>
    addressForms(label, numberLabel, street).some((f) => this.addressBlocked(f));
  /** A JSON value (a homes list, say) with an erased address written anywhere in it. */
  private holdsBlockedAddress(v: unknown): boolean {
    if (typeof v === "string") return this.addressBlocked(v);
    if (Array.isArray(v)) return v.some((i) => this.holdsBlockedAddress(i));
    if (v && typeof v === "object") return Object.values(v).some((i) => this.holdsBlockedAddress(i));
    return false;
  }
  claimBlocked = (key: string, value: unknown) =>
    this.has("claim_key", canon.claim_key(key, value)) ||
    (ADDRESS_KEY.test(key) && typeof value === "string" && this.addressBlocked(value)) ||
    (!!this.by.get("address_key")?.size &&
      value !== null &&
      typeof value === "object" &&
      this.holdsBlockedAddress(value));

  /** A claim erased on this one entity, or erased town-wide by key and value. */
  claimBlockedAt = (entityId: string, key: string, value: unknown) =>
    this.has("claim_key", canon.claim_at(entityId, key, value)) || this.claimBlocked(key, value);

  /** Every redacted value found anywhere in parsed JSON: strings alone, and key and value pairs. */
  scan(json: unknown): string[] {
    if (!this.size) return [];
    const hits: string[] = [];
    const visit = (x: unknown, inherited?: string, field?: string): void => {
      if (typeof x === "string") {
        if (this.addressBlocked(x)) hits.push("address_key");
        // A bare short number is no source id unless its field says so ("5" as a house number).
        const bare = /^\d{1,8}$/.test(x) && !(field && /id|alias|external|source/i.test(field));
        if (!bare) for (const ns of this.namespaces) if (this.aliasBlocked(ns, x)) hits.push("alias");
      } else if (Array.isArray(x)) for (const i of x) visit(i, inherited, field);
      else if (x && typeof x === "object") {
        const o = x as Record<string, unknown>;
        const owner = [o._id, o.entity_id].find((i): i is string => typeof i === "string") ?? inherited;
        for (const [k, v] of Object.entries(o)) {
          // Outlines and mesh bytes hold no text a redaction could name.
          if (k === "geometry" || k === "glb") continue;
          // A JSON-valued claim (an object or list) is hashed whole, except a GeoJSON shape.
          const whole = v !== null && typeof v === "object" && k !== "geometry" && k !== "features";
          if (v !== null && (typeof v !== "object" || whole)) {
            if (this.has("claim_key", canon.claim_key(k, v))) hits.push("claim_key");
            if (owner && this.has("claim_key", canon.claim_at(owner, k, v))) hits.push("claim_key");
          }
          visit(v, owner, k);
        }
      }
    };
    visit(json);
    return hits;
  }
}

/** The town's redactions as a checker. No redactions: no key needed. */
export async function loadRedactor(
  sql: Sql,
  townId: string,
  opts: { key?: string; namespaces?: string[] } = {},
): Promise<Redactor> {
  const rows = await sql<
    RedactionRow[]
  >`SELECT scope_rule, value_hmac FROM claim_redactions WHERE town_id = ${townId}`;
  return new Redactor(rows, opts.key ?? redactionKey(), opts.namespaces);
}
