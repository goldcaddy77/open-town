// Connectors turn a source into plain records: a stable id, the allowlisted properties and a WGS84
// GeoJSON geometry. A connector requests only the allowlisted fields and drops anything else the
// source sends, so a field that was never mapped never reaches the database.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorName, Geometry, Source } from "@opentown/contracts";
import { propertyCards } from "./cards";

export interface SourceRecord {
  props: Record<string, unknown>;
  geometry: Geometry | null;
}

export interface FetchResult {
  records: SourceRecord[];
  /** When the source says its data last changed, if it says. */
  editedAt: Date | null;
  retrievedAt: Date;
  rawSha256: string;
  /** Source fields a record did not give, by field name: the accounts to list as missing. */
  missing?: Record<string, string[]>;
}

export interface FetchOptions {
  /** Exactly the source fields to request; never empty. */
  fields: string[];
  packDir: string;
  /** [west, south, east, north] to limit a spatial query, in WGS84. */
  bbox?: [number, number, number, number];
}

export interface Connector {
  fetch(source: Source, opts: FetchOptions): Promise<FetchResult>;
}

export function defineConnector(c: Connector): Connector {
  return c;
}

const pick = (props: Record<string, unknown> | null | undefined, fields: string[]) => {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (props && f in props) out[f] = props[f];
  return out;
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Optional on-disk cache of raw responses (OPENTOWN_CACHE_DIR), so repeated local runs stay offline. */
async function cachedGet(url: string): Promise<string> {
  const dir = process.env.OPENTOWN_CACHE_DIR;
  const file = dir ? join(dir, `${sha(url)}.json`) : null;
  if (file && existsSync(file)) return readFileSync(file, "utf8");
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "open-town/0.1 (+https://github.com/goldcaddy77/open-town)" },
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
      const text = await res.text();
      // ArcGIS reports failures as 200 with an error body; never cache one.
      if (/^\s*\{\s*"error"/.test(text)) throw new Error(`source error for ${url}: ${text.slice(0, 200)}`);
      if (file) {
        mkdirSync(dir!, { recursive: true });
        writeFileSync(file, text);
      }
      return text;
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastError;
}

const arcgis = defineConnector({
  async fetch(source, { fields, bbox }) {
    if (!fields.length)
      throw new Error(
        `source ${source.key}: empty field allowlist (a boundary source needs a where on one field)`,
      );
    const base = source.url!.replace(/\/+$/, "");
    const meta = JSON.parse(await cachedGet(`${base}?f=json`));
    if (meta.error) throw new Error(`source ${source.key}: ${JSON.stringify(meta.error)}`);
    const pageSize = Math.min(Number(meta.maxRecordCount) || 1000, 2000);
    const edited = meta.editingInfo?.dataLastEditDate ?? meta.editingInfo?.lastEditDate;
    const idField: string = meta.objectIdField ?? "OBJECTID";
    const records: SourceRecord[] = [];
    const hash = createHash("sha256");
    for (let offset = 0; ; offset += pageSize) {
      const q = new URLSearchParams({
        where: source.where ?? "1=1",
        outFields: fields.join(","),
        outSR: "4326",
        f: "geojson",
        orderByFields: idField,
        resultOffset: String(offset),
        resultRecordCount: String(pageSize),
      });
      if (bbox) {
        q.set("geometry", bbox.join(","));
        q.set("geometryType", "esriGeometryEnvelope");
        q.set("inSR", "4326");
        q.set("spatialRel", "esriSpatialRelIntersects");
      }
      const text = await cachedGet(`${base}/query?${q}`);
      hash.update(text);
      const page = JSON.parse(text);
      if (page.error) throw new Error(`source ${source.key}: ${JSON.stringify(page.error)}`);
      const feats = page.features ?? [];
      for (const f of feats)
        records.push({ props: pick(f.properties, fields), geometry: f.geometry ?? null });
      const more = page.exceededTransferLimit || page.properties?.exceededTransferLimit;
      if (feats.length < pageSize && !more) break;
      if (!feats.length) break;
    }
    return {
      records,
      editedAt: edited ? new Date(edited) : null,
      retrievedAt: new Date(),
      rawSha256: hash.digest("hex"),
    };
  },
});

const geojsonFile = defineConnector({
  async fetch(source, { fields, packDir }) {
    if (!fields.length)
      throw new Error(
        `source ${source.key}: empty field allowlist (a boundary source needs a where on one field)`,
      );
    const text = readFileSync(join(packDir, source.path!), "utf8");
    const fc = JSON.parse(text);
    const records = (fc.features ?? []).map(
      (f: { properties: Record<string, unknown>; geometry: Geometry }) => ({
        props: pick(f.properties, fields),
        geometry: f.geometry ?? null,
      }),
    );
    return { records, editedAt: null, retrievedAt: new Date(), rawSha256: sha(text) };
  },
});

export const connectors: Record<ConnectorName, Connector> = {
  "property-cards": propertyCards,
  "arcgis-featureserver": arcgis,
  "geojson-file": geojsonFile,
  // A person's observation has nothing to fetch: its claims sit in the pack.
  observation: defineConnector({
    fetch: async () => {
      throw new Error("an observation source has no records to fetch");
    },
  }),
};
