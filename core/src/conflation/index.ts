// The conflation pipeline: canonical pre-pass, Stage 1 verified aliases, Stage 2 physical exclusion
// and bipartite matching, Stage 3 credit-only-the-delta. Pure and offline: the same features in any
// order give a byte-identical result.
import { aliasKey, type CInc, canonEntity, canonicalize, matchGroup, type State } from "./algorithm";
import { judgeFeature } from "./dedupe";
import type {
  Alias,
  ConflateOptions,
  ConflationResult,
  ExistingEntity,
  Incoming,
  Lineage,
  PackMetrics,
  PartGroup,
} from "./types";

export { canonicalize, type PointFact, suppressPointOverlaps, TREE_EXCLUSION_M, teardown } from "./algorithm";
export { minCostAssignment } from "./bipartite";
export { judgeFeature, judgeField, rankCmp } from "./dedupe";
export { geomHash, overlap, snapRing } from "./geom";
export * from "./types";

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortBy = <T>(xs: T[], key: (x: T) => string): T[] => xs.sort((a, b) => cmpStr(key(a), key(b)));

/** Only attached aliases count; a detached row is history. Sorted so no input order picks the survivor. */
function liveAliases(aliases: Alias[]): Map<string, Alias> {
  const live = aliases
    .filter((a) => !a.detached)
    .sort(
      (a, b) =>
        cmpStr(a.source_namespace, b.source_namespace) ||
        cmpStr(a.external_id, b.external_id) ||
        cmpStr(a.entity_id, b.entity_id) ||
        cmpStr(a.pack_version ?? "", b.pack_version ?? ""),
    );
  return new Map(live.map((a) => [aliasKey(a.source_namespace, a.external_id), a]));
}

export function conflate(
  incoming: Incoming[],
  existing: ExistingEntity[],
  aliases: Alias[] = [],
  lineage: Lineage[] = [],
  opts: ConflateOptions = {},
): ConflationResult {
  const res: ConflationResult = {
    matches: [],
    minted: [],
    closed: [],
    lineage: [],
    alias_upserts: [],
    alias_detaches: [],
    dropped: [],
    ambiguous: [],
    field_drops: [],
    suppressed_overlap: [],
    part_groups: [],
    cannot_link: [],
    attribution: [],
    metrics: [],
  };
  const ents = new Map<string, ReturnType<typeof canonEntity>>();
  for (const e of [...existing].sort((a, b) => cmpStr(a.id, b.id))) {
    const c = canonEntity({ ...e, claims: [...(e.claims ?? [])] });
    ents.set(e.id, c);
  }
  const st: State = {
    ents,
    aliases: liveAliases(aliases),
    lineage: [...lineage],
    claimed: new Map(),
    linearAuthority: new Map(),
    blocks: [],
    handDetached: new Set(
      aliases
        .filter((a) => a.detached_by_hand)
        .map((a) => `${aliasKey(a.source_namespace, a.external_id)}\u0000${a.entity_id}`),
    ),
    bornSeq: opts.born_seq_floor ?? existing.reduce((m, e) => Math.max(m, e.born_seq ?? 0), 0),
    opts,
    res,
  };

  const { feats, duplicates } = canonicalize(incoming);
  for (const d of duplicates)
    res.dropped.push({
      source_namespace: d.source_namespace,
      external_id: d.external_id,
      reason: "duplicate_key",
    });

  // One pack version at a time, strongest first, so a census lays down trees before LiDAR refines them.
  const groups = new Map<string, CInc[]>();
  for (const f of feats) groups.set(f.origin, [...(groups.get(f.origin) ?? []), f]);
  const ordered = [...groups.values()].sort((a, b) => {
    const pa = a.reduce((m, f) => Math.max(m, f.f.precedence), -Infinity);
    const pb = b.reduce((m, f) => Math.max(m, f.f.precedence), -Infinity);
    return pb - pa || cmpStr(a[0]!.origin, b[0]!.origin);
  });

  for (const group of ordered) {
    const { source_namespace: ns, pack_version: pv } = group[0]!.f;
    const m: PackMetrics = {
      source_namespace: ns,
      pack_version: pv,
      duplicate_count: 0,
      refinement_count: 0,
      net_new_count: 0,
      trample_attempt_count: 0,
      dropped_count: 0,
      cannot_link_count: 0,
      quarantined: false,
    };
    const cannotBefore = res.cannot_link.length;
    let matchedFeatures = 0;
    const decisions = matchGroup(st, group);
    const credit = (inc: CInc, entity_id: string, key: string, kind: "net_new" | "refinement") => {
      const a = inc.f.attrs?.[key];
      const row = {
        entity_id,
        key,
        value: a ? a.value : inc.hash,
        method: a ? a.method : null,
        precedence: a ? a.precedence : inc.f.precedence,
        as_of: a ? a.as_of : inc.f.as_of,
        source_namespace: inc.f.source_namespace,
        pack_version: inc.f.pack_version,
        external_id: inc.f.external_id,
        contributor: inc.f.contributor ?? inc.f.source_namespace,
        kind,
      };
      res.attribution.push(row);
      if (a)
        st.ents.get(entity_id)!.e.claims!.push({
          id: `claim:${inc.f.source_namespace}:${inc.f.external_id}:${key}`,
          key,
          value: a.value,
          method: a.method,
          precedence: a.precedence,
          as_of: a.as_of,
          credit: row.contributor,
        });
    };
    for (const d of decisions) {
      const inc = d.inc;
      if (d.dropped) {
        m.dropped_count++;
      } else if (d.minted) {
        m.net_new_count++;
        credit(inc, d.minted, "$geometry", "net_new");
        for (const key of Object.keys(inc.f.attrs ?? {}).sort()) credit(inc, d.minted, key, "net_new");
      } else if (d.entity_id) {
        res.matches.push({
          source_namespace: inc.f.source_namespace,
          external_id: inc.f.external_id,
          entity_id: d.entity_id,
          stage: d.stage!,
        });
        const ent = st.ents.get(d.entity_id)!;
        const verdict = judgeFeature(d.entity_id, inc.f.attrs ?? {}, ent.e.claims ?? []);
        for (const x of verdict.dropped)
          res.field_drops.push({
            entity_id: d.entity_id,
            key: x.key,
            source_namespace: inc.f.source_namespace,
            external_id: inc.f.external_id,
            reason: x.reason,
          });
        for (const x of verdict.inserted) credit(inc, d.entity_id, x.key, x.as);
        matchedFeatures++;
        if (verdict.outcome === "refinement") m.refinement_count++;
        else if (verdict.outcome === "duplicate") m.duplicate_count++;
        // A feature that refined one field but tried to overwrite another still counts as an attempt.
        if (verdict.trample_attempts > 0) m.trample_attempt_count++;
      }
    }
    m.cannot_link_count = res.cannot_link.length - cannotBefore;
    const matched = matchedFeatures;
    m.quarantined =
      m.trample_attempt_count >= (opts.quarantine_min ?? 10) &&
      m.trample_attempt_count / Math.max(matched, 1) >= (opts.quarantine_ratio ?? 0.5);
    res.metrics.push(m);
  }

  // Containment groups from the part_of edges this run emitted.
  const wholes = new Map<string, Set<string>>();
  for (const l of res.lineage)
    if (l.kind === "part_of") wholes.set(l.to, (wholes.get(l.to) ?? new Set()).add(l.from));
  for (const [whole, parts] of wholes) {
    // The whole is weighed against its parts as a group: whichever side outranks draws the massing,
    // and the other side attaches attributes only, so no shell is drawn twice and none is left out.
    const rank = (c: { e: ExistingEntity; id: string }) => [c.e.precedence ?? 0, c.e.as_of ?? ""] as const;
    const best = [...parts]
      .map((id) => st.ents.get(id)!)
      .sort((a, b) => rank(b)[0] - rank(a)[0] || cmpStr(rank(b)[1], rank(a)[1]) || cmpStr(a.id, b.id))[0]!;
    const w = st.ents.get(whole)!;
    const [wp, wd] = rank(w);
    const [pp, pd] = rank(best);
    const wholeWins = wp !== pp ? wp > pp : wd !== pd ? wd > pd : true;
    const sortedParts = [...parts].sort();
    const g: PartGroup = {
      whole,
      parts: sortedParts,
      massing: wholeWins ? [whole] : sortedParts,
      attributes_only: wholeWins ? sortedParts : [whole],
    };
    res.part_groups.push(g);
  }

  const ck = (...xs: (string | number)[]) => xs.join("\u0000");
  sortBy(res.matches, (x) => ck(x.source_namespace, x.external_id));
  sortBy(res.minted, (x) => ck(x.entity_id));
  res.closed = sortBy([...new Map(res.closed.map((c) => [c.entity_id, c])).values()], (x) => x.entity_id);
  sortBy(res.lineage, (x) => ck(x.from, x.to, x.kind));
  sortBy(res.alias_upserts, (x) => ck(x.source_namespace, x.external_id, x.entity_id));
  sortBy(res.alias_detaches, (x) => ck(x.source_namespace, x.external_id, x.entity_id, x.reason));
  sortBy(res.dropped, (x) => ck(x.source_namespace, x.external_id, x.reason));
  sortBy(res.ambiguous, (x) => ck(x.source_namespace, x.external_id));
  sortBy(res.field_drops, (x) => ck(x.entity_id, x.key, x.source_namespace, x.external_id));
  sortBy(res.suppressed_overlap, (x) => ck(x.entity_id, x.by));
  sortBy(res.part_groups, (x) => x.whole);
  sortBy(res.cannot_link, (x) => ck(x.source_namespace, x.external_id));
  sortBy(res.attribution, (x) => ck(x.entity_id, x.key, x.source_namespace, x.external_id));
  sortBy(res.metrics, (x) => ck(x.source_namespace, x.pack_version));
  return res;
}

/** The bulk overlap numbers for an ingest report, summed over packs. */
export function totals(
  r: ConflationResult,
): Omit<PackMetrics, "source_namespace" | "pack_version" | "quarantined"> & { quarantined_packs: string[] } {
  const t = {
    duplicate_count: 0,
    refinement_count: 0,
    net_new_count: 0,
    trample_attempt_count: 0,
    dropped_count: 0,
    cannot_link_count: 0,
  };
  for (const m of r.metrics) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += m[k];
  return {
    ...t,
    quarantined_packs: r.metrics
      .filter((m) => m.quarantined)
      .map((m) => `${m.source_namespace}@${m.pack_version}`),
  };
}
