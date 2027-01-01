// What a load would do to things the town already has, and holds for a look: closing a house, replacing it
// with another, splitting it, or moving an id from one tree or street thing to another. Pure: the list is
// worked out from the matcher's verdict, so the same load always gives the same list and the same name.
import { createHash } from "node:crypto";
import type { ConflationResult } from "./types";

export type ReviewAction = "close" | "replace" | "split" | "move";

export interface ReviewItem {
  /** The thing the town already has. */
  entity: string;
  action: ReviewAction;
  /** What takes its place (replace, split) or takes its id (move); a new thing is named `new:...` until written. */
  to?: string;
  /** The record id that moves, as `source/id`. */
  record?: string;
}

/** An item as listed to a person: with whether the thing carries a fact somebody set by hand. */
export type MarkedItem = ReviewItem & { handSet: boolean };

const isExisting = (id: string) => !id.startsWith("new:");
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The things this verdict would close, replace, split or move an id off, in a fixed order. */
export function reviewItems(r: ConflationResult): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const c of r.closed) if (isExisting(c.entity_id)) items.push({ entity: c.entity_id, action: "close" });
  for (const l of r.lineage) {
    if (l.kind === "part_of" || !isExisting(l.from)) continue;
    items.push({
      entity: l.from,
      action: l.kind === "split_into" ? "split" : "replace",
      to: l.to,
    });
  }
  // An id moves when it leaves one thing and an alias to another thing is written for the same record.
  const upserts = new Map(
    // A source whose row ids are renumbered every run has no persistent id to move.
    r.alias_upserts
      .filter((a) => a.id_stability !== "none")
      .map((a) => [`${a.source_namespace}/${a.external_id}`, a.entity_id]),
  );
  for (const d of r.alias_detaches) {
    // A stale alias on an already closed thing is rematched to its successor: nothing open is moved.
    if (d.reason === "entity_closed") continue;
    const record = `${d.source_namespace}/${d.external_id}`;
    const to = upserts.get(record);
    if (isExisting(d.entity_id) && to !== undefined && to !== d.entity_id)
      items.push({ entity: d.entity_id, action: "move", to, record });
  }
  const seen = new Set<string>();
  return items
    .sort(
      (a, b) =>
        cmp(a.entity, b.entity) ||
        cmp(a.action, b.action) ||
        cmp(a.to ?? "", b.to ?? "") ||
        cmp(a.record ?? "", b.record ?? ""),
    )
    .filter((i) => {
      const k = JSON.stringify([i.entity, i.action, i.to ?? "", i.record ?? ""]);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/**
 * The name of a list: twelve hex digits of what it holds. A person who has looked at the list names it on the
 * next sync, and only a load that still gives exactly this list goes in.
 */
export function reviewIdOf(layer: string, items: ReviewItem[]): string {
  const text = JSON.stringify([layer, items.map((i) => [i.entity, i.action, i.to ?? "", i.record ?? ""])]);
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}
