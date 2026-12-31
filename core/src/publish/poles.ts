// Which poles a release publishes, and which of their wire spans. Pure.
//
// A span is keyed `<to kind>:<to key>:<wire kind>` (see estimators/wires.ts). A pole inside the
// published area is published with its pole-to-pole spans and the drops to buildings the area
// publishes; a drop to a building outside it is left off. A pole outside it is published only when one of its spans ends
// at a building the area publishes, and then carries only the spans that end at a published building
// or a published pole, so no wire runs off to a place the release does not show.

export interface PoleCandidate {
  id: string;
  stableKey: string;
  /** Inside the published area. */
  inside: boolean;
  /** The pole's published `wire.spans`, keyed as above. */
  spans: Record<string, unknown>;
}

/** The kind and key a span ends at, or null when the key is not of the `kind:key:wire` shape. */
export function spanEnd(spanKey: string): { kind: string; key: string } | null {
  const a = spanKey.indexOf(":");
  const b = spanKey.lastIndexOf(":");
  if (a <= 0 || b <= a) return null;
  return { kind: spanKey.slice(0, a), key: spanKey.slice(a + 1, b) };
}

/**
 * The poles to publish, by id, each with the span keys it keeps. A pole absent from the result is left
 * out. `buildings` holds the stable keys of the buildings published; `poleKind` is the kind spans use
 * for a pole end.
 */
export function choosePoles(
  poles: PoleCandidate[],
  buildings: ReadonlySet<string>,
  poleKind = "pole",
): Map<string, string[]> {
  const serves = (p: PoleCandidate) =>
    Object.keys(p.spans).some((k) => {
      const e = spanEnd(k);
      return e !== null && e.kind === "building" && buildings.has(e.key);
    });
  const kept = poles.filter((p) => p.inside || serves(p));
  const poleKeys = new Set(kept.map((p) => p.stableKey));
  const out = new Map<string, string[]>();
  for (const p of kept) {
    const keys = Object.keys(p.spans);
    if (p.inside) {
      // A drop to a house this area does not draw would end in empty space: only those spans go.
      out.set(
        p.id,
        keys.filter((k) => {
          const e = spanEnd(k);
          return !(e && e.kind === "building" && !buildings.has(e.key));
        }),
      );
      continue;
    }
    out.set(
      p.id,
      keys.filter((k) => {
        const e = spanEnd(k);
        if (!e) return false;
        return e.kind === "building" ? buildings.has(e.key) : e.kind === poleKind && poleKeys.has(e.key);
      }),
    );
  }
  return out;
}
