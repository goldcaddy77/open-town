// What the inspect panel says about one entity: its title from the layer's template, each row with
// its value, unit and how it is known. Estimates say so; measured values name their source.
import type { ChunkFeature, ReleaseLayer, ReleaseManifest } from "@opentown/contracts";
import type { Inspection, InspectRow } from "./feature";

const METHOD_WORDS: Record<string, string> = {
  surveyed: "Surveyed",
  measured: "Measured",
  observed_photo: "Checked against a photo",
  recorded: "Recorded",
  reported: "Reported",
  derived: "From linked records",
  estimated: "Estimated",
};

function formatValue(v: unknown, unit: string | null): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    if (unit === "m") return `${v.toFixed(1)} m (${Math.round(v / 0.3048)} ft)`;
    if (unit === "deg") return `${Math.round(v)}°`;
    if (unit === "year") return String(v);
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  if (typeof v === "string") {
    if (/^#[0-9a-f]{6}$/i.test(v)) return v.toUpperCase();
    const c = calm(v);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("windows_per_storey" in o)
      return `${o.windows_per_storey} windows a storey${o.door ? ", one door" : ""}`;
    return JSON.stringify(v);
  }
  return String(v);
}

/** Sources often shout ("12 ELM ST"); show words in title case, leave mixed case alone. */
export const calm = (s: string) =>
  /[a-z]/.test(s)
    ? s
    : s
        .split(" ")
        .map((w) => (/\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()))
        .join(" ");

export function fillTemplate(t: string, props: Record<string, unknown>): string {
  return t.replace(/\{([a-z0-9_.]+)\}/g, (_, k) => {
    const v = props[k];
    return v === undefined || v === null ? "" : calm(String(v));
  });
}

export function inspectFeature(manifest: ReleaseManifest, layer: ReleaseLayer, f: ChunkFeature): Inspection {
  const p = f.properties;
  const sources = new Map(manifest.attribution.map((a) => [a.key, a]));
  const rows: InspectRow[] = [];
  for (const key of layer.inspect?.rows ?? []) {
    if (p[key] === undefined) continue;
    const def = manifest.attributes[key];
    const prov = p._p[key];
    const method = prov?.[0] ?? "recorded";
    const source = prov?.[2] ? sources.get(prov[2]) : undefined;
    const provenance = [METHOD_WORDS[method] ?? method, source ? source.title.toLowerCase() : null]
      .filter(Boolean)
      .join(", ");
    rows.push({
      key,
      label: def?.label ?? key,
      value: formatValue(p[key], def?.unit ?? null),
      provenance: prov?.[1] === "disputed" ? `${provenance} (sources disagree)` : provenance,
      estimated: method === "estimated",
    });
  }
  const notes: string[] = [];
  if (p._f?.currency === "possibly_outdated")
    notes.push(
      `Outline may be out of date: the outline was recorded ${String(p._f.geometry_as_of ?? "").slice(0, 7)} and the building is dated ${String(p._f.built_year ?? "")}.`,
    );
  if (p._f?.detail_cap) notes.push("Shown at public-record detail only, at the owner's request.");
  const geom = p._p._geometry;
  if (geom) {
    const s = geom[2] ? sources.get(geom[2]) : undefined;
    notes.push(
      `Outline: ${(METHOD_WORDS[geom[0]] ?? geom[0]).toLowerCase()}${s ? `, ${s.title.toLowerCase()}` : ""}.`,
    );
  }
  return {
    entityId: p._id,
    layer: layer.key,
    title: fillTemplate(layer.inspect?.title ?? layer.title, p).trim() || layer.title,
    rows,
    notes,
  };
}
