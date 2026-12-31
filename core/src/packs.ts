// Reading pack folders: discovery, validation, hashing, and the personal-data gate.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { type LayerSpec, PackManifest } from "@opentown/contracts";
import { describeFinding, scanColumns } from "./privacy/values";
import { termsFindings } from "./terms";

export interface LoadedPack {
  dir: string;
  manifest: PackManifest;
  manifestSha256: string;
  contentSha256: string;
}

/**
 * Source fields that carry personal data are refused outright, whatever key they map to: owner,
 * grantee, taxpayer and occupant fields, mailing-address fields (assessors prefix them M_ or OWN_),
 * editor and creator usernames, contact details, personal names, and free text, which can hold
 * anything. A denylist cannot be complete, so it backs up the real gate: a connector only ever
 * requests the fields a pack maps, and every pack is reviewed.
 */
export const PERSONAL_FIELD =
  /owner|^own_|^own\d|_own_|grantee|grantor|taxpayer|^resident$|resident_?name|occupant|tenant|landlord|^m_|mail|editor|edited_?by|created_?by|modified_?by|_user$|^user|creator|last_edit|full_?name|first_?name|last_?name|contact|phone|email|notes?$|notes?_|remark|comment|^desc|description|editreason/i;
/** Source field names must be plain identifiers: no "*", commas or spaces reach a query. */
export const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function sourceFieldsOf(manifest: PackManifest, sourceKey: string): string[] {
  const fields = new Set<string>();
  for (const l of manifest.layers.filter((l) => l.from === sourceKey))
    for (const f of layerFields(l)) fields.add(f);
  if (manifest.town?.boundary.from === sourceKey)
    for (const k of Object.keys(manifest.town.boundary.where ?? {})) fields.add(k);
  return [...fields].sort();
}

export function layerFields(l: LayerSpec): string[] {
  return [
    l.id,
    ...Object.values(l.fields).map((f) => f.from),
    ...Object.keys(l.where ?? {}),
    // The column the layer reads each record's date from is asked of the source too.
    ...(l.true_date && "column" in l.true_date ? [l.true_date.column] : []),
    ...Object.values(l.conflate?.fields ?? {}).filter((x): x is string => Boolean(x)),
  ];
}

/** The properties of each feature of a GeoJSON file in a pack folder. */
function featureProps(file: string, packFile: string): Record<string, unknown>[] {
  let doc: { features?: { properties?: Record<string, unknown> | null }[] };
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${packFile}: ${file} is not readable JSON`);
  }
  return (doc.features ?? []).map((f) => f.properties ?? {});
}

function hashDir(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith(".")) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else
        h.update(`${relative(dir, p)}\0`)
          .update(readFileSync(p))
          .update("\0");
    }
  };
  walk(dir);
  return h.digest("hex");
}

export function loadPack(dir: string): LoadedPack {
  const path = join(dir, "pack.json");
  const text = readFileSync(path, "utf8");
  const parsed = PackManifest.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(
      `${path}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  const manifest = parsed.data;
  for (const s of manifest.sources) {
    const fields = sourceFieldsOf(manifest, s.key);
    // Only query connectors put field names into a request; a file's keys can be anything.
    const bad = s.connector === "geojson-file" ? [] : fields.filter((f) => !FIELD_NAME.test(f));
    if (bad.length)
      throw new Error(
        `${path}: source ${s.key} names fields that are not plain identifiers: ${bad.join(", ")}`,
      );
    const personal = fields.filter((f) => PERSONAL_FIELD.test(f));
    if (personal.length)
      throw new Error(`${path}: source ${s.key} maps personal or free-text fields: ${personal.join(", ")}`);
    const hasFile = s.connector === "geojson-file" || s.connector === "property-cards";
    if (
      hasFile &&
      (isAbsolute(s.path!) ||
        normalize(s.path!)
          .split(/[\\/]/)
          .some((x) => x === ".." || (x.startsWith(".") && x !== ".")))
    )
      throw new Error(`${path}: source ${s.key} path ${s.path} must stay inside the pack folder`);
    if (hasFile && !existsSync(join(dir, s.path!)))
      throw new Error(`${path}: source ${s.key} file ${s.path} is missing`);
    // The values of a file are read too: a phone number, an email address or a person's name in an innocent column.
    if (s.connector === "geojson-file" && s.path && existsSync(join(dir, s.path)) && fields.length) {
      const found = scanColumns(featureProps(join(dir, s.path), path), fields);
      if (found.length)
        throw new Error(
          `${path}: source ${s.key} holds personal details: ${found.map(describeFinding).join("; ")}`,
        );
    }
  }
  const { refused } = termsFindings(manifest);
  if (refused.length)
    throw new Error(
      `${path}: ${refused.map((r) => `source ${r.source} is refused: ${r.reason}`).join("; ")}`,
    );
  return {
    dir,
    manifest,
    manifestSha256: createHash("sha256").update(text).digest("hex"),
    contentSha256: hashDir(dir),
  };
}

/** Every folder holding a pack.json, directly under each root. */
export function discoverPacks(roots: string[]): LoadedPack[] {
  const out: LoadedPack[] = [];
  const seen = new Map<string, string>();
  for (const root of roots) {
    if (!existsSync(root)) throw new Error(`pack directory ${root} does not exist`);
    // A root may be one pack folder, or a folder of pack folders.
    const dirs = existsSync(join(root, "pack.json")) ? [""] : readdirSync(root).sort();
    for (const name of dirs) {
      const dir = join(root, name);
      if (!statSync(dir).isDirectory() || !existsSync(join(dir, "pack.json"))) continue;
      const p = loadPack(dir);
      const prior = seen.get(p.manifest.name);
      if (prior) throw new Error(`pack ${p.manifest.name} found twice: ${prior} and ${dir}`);
      seen.set(p.manifest.name, dir);
      out.push(p);
    }
  }
  return out;
}

export const KIND_ORDER: Record<string, number> = {
  core: 0,
  layer: 1,
  "building-set": 1,
  corrections: 2,
  contribution: 2,
  town: 3,
  area: 4,
};
/** Install order: core first, data packs, then towns (which include them), then areas. */
export const installOrder = (packs: LoadedPack[]) =>
  [...packs].sort(
    (a, b) =>
      (KIND_ORDER[a.manifest.kind] ?? 9) - (KIND_ORDER[b.manifest.kind] ?? 9) ||
      a.manifest.name.localeCompare(b.manifest.name),
  );
