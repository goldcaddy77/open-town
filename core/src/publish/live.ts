// Everything that stands between a finished release and `live.json`, the one small file the page reads first:
// the checks a site deploy runs (the release is newer, no hidden thing is in a file, the packs are sound, every
// new file reads back), the page-version gate, finishing a flip that did not reach the store, and taking the
// files of a hidden home off the public site. Each check throws a `PublishRefused` that says which and why.
import { type LivePointer, MIN_PAGE_FOR_DATA, PackManifest } from "@opentown/contracts";
import type { Sql } from "../db";
import { blobHashesFor, canaryHits } from "../privacy/canary";
import { loadPrivacyPolicy } from "../privacy/firewall";
import { loadRedactor } from "../privacy/redactions";
import { type Store, sha256Of } from "../store";
import { pruneReuseIndexes } from "./reuse";

export class PublishRefused extends Error {
  constructor(
    readonly why: "not_newer" | "page_too_old" | "page_unknown" | "packs" | "read_back",
    message: string,
  ) {
    super(message);
    this.name = "PublishRefused";
  }
}

export const townListKey = "data/towns.json";

/**
 * Writes the list of towns the front page shows into the store, so a page built apart from its data finds it.
 * Only towns with a listed area appear; unlisted areas open by link.
 */
export async function writeTownList(sql: Sql, store: Store): Promise<void> {
  const towns = await sql`SELECT DISTINCT t.slug, t.name, t.region FROM towns t
    JOIN coverage_areas ca ON ca.town_id = t.id AND ca.published AND ca.listed
    JOIN town_packs tp ON tp.town_id = t.id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
    WHERE t.live_release_id IS NOT NULL ORDER BY t.name`;
  await store.put(townListKey, JSON.stringify(towns), "application/json");
}

export const liveKey = (slug: string) => `data/${slug}/live.json`;

/** What the page version of the live site is, or undefined for a page built before pages had a version. */
export type LivePage = () => Promise<number | undefined>;

/** The pointer the store holds for a town, or null when there is none or it cannot be read. */
export async function readLive(store: Store, slug: string): Promise<LivePointer | null> {
  const bytes = await store.get?.(liveKey(slug));
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as LivePointer;
  } catch {
    return null;
  }
}

/** The release about to go live must be newer than the one the store says is live. */
export function assertNewerThanLive(live: LivePointer | null, seq: number): void {
  if (live && "seq" in live && live.seq >= seq)
    throw new PublishRefused(
      "not_newer",
      `release ${seq} is not newer than the live release ${live.seq}: nothing was made live`,
    );
}

/** Refuses to go live when the live page is older than the oldest page that reads these files. */
export async function assertPageCanRead(
  livePage: LivePage | undefined,
  min = MIN_PAGE_FOR_DATA,
): Promise<void> {
  if (!livePage) return;
  let page: number | undefined;
  try {
    page = await livePage();
  } catch (e) {
    throw new PublishRefused(
      "page_unknown",
      `cannot tell which page version is live (${e instanceof Error ? e.message : String(e)}): nothing was made live`,
    );
  }
  if ((page ?? 0) < min)
    throw new PublishRefused(
      "page_too_old",
      `the live page is version ${page ?? "unknown"} and these files need version ${min}: deploy the page first, then publish`,
    );
}

/** Reads the live page version from the site's `version.json`. */
export function livePageFromSite(siteUrl: string, send: typeof fetch = fetch): LivePage {
  return async () => {
    const res = await send(new URL("version.json", siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`version.json: HTTP ${res.status}`);
    const v = (await res.json()) as { page?: unknown };
    return typeof v.page === "number" ? v.page : undefined;
  };
}

/** What is wrong with the packs a release was made from, right now: none, a revoked one, a changed one, a manifest that does not parse. */
export async function packsProblems(
  sql: Sql,
  townId: string,
  versions: { id: string; name: string; version: string; manifest: unknown }[],
): Promise<string[]> {
  if (!versions.length) return ["the release has no pack"];
  const problems: string[] = [];
  const ids = versions.map((v) => v.id);
  const now = await sql<{ id: string; status: string; active: string | null; enabled: boolean | null }[]>`
    SELECT v.id, v.status, tp.active_version_id AS active, tp.enabled
    FROM pack_versions v LEFT JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id
    WHERE v.id = ANY(${ids}::uuid[])`;
  const byId = new Map(now.map((r) => [r.id, r]));
  for (const v of versions) {
    const label = `${v.name} ${v.version}`;
    const r = byId.get(v.id);
    if (!r) problems.push(`${label} is gone`);
    else {
      if (r.status === "revoked") problems.push(`${label} was withdrawn while the release was made`);
      if (r.active !== v.id) problems.push(`${label} is no longer the town's active version`);
      else if (!r.enabled) problems.push(`${label} is switched off for the town`);
    }
    if (!PackManifest.safeParse(v.manifest).success)
      problems.push(`${label} has a manifest that does not parse`);
  }
  return problems;
}

/** Every file just written must read back under its own name: a file is named by the hash of its bytes. */
export async function assertReadBack(
  store: Store,
  files: { key: string; hash: string }[],
  perBatch = 32,
): Promise<void> {
  if (!store.get) throw new PublishRefused("read_back", `the store ${store.describe()} cannot be read back`);
  const bad: string[] = [];
  for (let i = 0; i < files.length; i += perBatch)
    await Promise.all(
      files.slice(i, i + perBatch).map(async (f) => {
        const bytes = await store.get!(f.key);
        if (!bytes) bad.push(`${f.key} is missing`);
        else if (sha256Of(bytes) !== f.hash) bad.push(`${f.key} reads back different`);
      }),
    );
  if (bad.length)
    throw new PublishRefused(
      "read_back",
      `${bad.length} file(s) did not read back, nothing was made live: ${bad.sort().slice(0, 5).join("; ")}`,
    );
}

export const liveText = (
  slug: string,
  seq: number,
  manifest: unknown,
  highWater: number,
  min = MIN_PAGE_FOR_DATA,
) => JSON.stringify({ town: slug, seq, manifest, high_water_seq: highWater, min_page: min });

export const withdrawnText = (slug: string, min = MIN_PAGE_FOR_DATA) =>
  JSON.stringify({ town: slug, withdrawn: true, min_page: min });

const BLOB = /blobs\/([0-9a-f]{64})\.(json|bin)/g;

/** Every file a release reaches from its manifest, as store keys, and the text of each json one (read to find the files it names). */
async function reachableKeys(
  store: Store,
  manifestKey: string,
): Promise<{ keys: string[]; texts: Map<string, string> }> {
  const seen = new Set<string>([manifestKey]);
  const texts = new Map<string, string>();
  const todo = [manifestKey];
  while (todo.length) {
    const key = todo.pop()!;
    if (key.endsWith(".bin")) continue;
    const bytes = await store.get!(key);
    if (!bytes) continue;
    const text = new TextDecoder().decode(bytes);
    texts.set(key, text);
    for (const m of text.matchAll(BLOB)) {
      const k = `data/blobs/${m[1]}.${m[2]}`;
      if (!seen.has(k)) {
        seen.add(k);
        todo.push(k);
      }
    }
  }
  return { keys: [...seen], texts };
}

const hashOfKey = (key: string) => /([0-9a-f]{64})\.(json|bin)$/.exec(key)?.[1];

/**
 * After a run where the database committed a release but `live.json` was not written: writes it now, and says so.
 * The release's own files are read back and none may hold a home hidden since; a release that does is left off
 * the site, and the run publishes a new one. Returns the release number finished, or null when nothing was pending.
 */
export async function finishPendingLive(
  sql: Sql,
  townId: string,
  slug: string,
  store: Store,
  opts: { livePage?: LivePage; log?: (m: string) => void },
): Promise<number | null> {
  if (!store.get) return null;
  const [db] = await sql<
    { seq: number; manifest_url: string; manifest_sha256: string; high_water_seq: string }[]
  >`
    SELECT r.seq, r.manifest_url, r.manifest_sha256, r.high_water_seq::text FROM towns t
    JOIN releases r ON r.id = t.live_release_id AND r.status = 'live' WHERE t.id = ${townId}`;
  if (!db) return null;
  const live = await readLive(store, slug);
  if (live && "seq" in live && live.seq >= db.seq) return null;
  const manifestKey = `data/${db.manifest_url}`;
  const manifest = await store.get(manifestKey);
  if (!manifest || sha256Of(manifest) !== db.manifest_sha256) {
    opts.log?.(`release ${db.seq} was committed but its manifest is not in the store: it cannot be finished`);
    return null;
  }
  await assertPageCanRead(opts.livePage);
  const { keys, texts } = await reachableKeys(store, manifestKey);
  // A file of the old release that is gone or changed cannot be put back: the release is left off the site and
  // the run publishes a new one, so one lost file never stops the town from publishing again.
  // Read back first, so only files that match their hash are parsed below.
  try {
    await assertReadBack(
      store,
      keys.map((key) => ({ key, hash: hashOfKey(key) ?? sha256Of(manifest) })),
    );
  } catch (e) {
    if (!(e instanceof PublishRefused)) throw e;
    opts.log?.(
      `release ${db.seq} was committed but is not whole in the store (${e.message}): it cannot be finished`,
    );
    return null;
  }
  // A hidden home or an erased value anywhere in the release's files: it is left off the site.
  const policy = await loadPrivacyPolicy(sql, townId);
  const redactor = await loadRedactor(sql, townId);
  // The index of which file held which entity covers the files that name no one in text (a backdrop, a .bin).
  const hashes = keys.map(hashOfKey).filter((h): h is string => !!h);
  const indexed = new Set(await blobHashesFor(sql, [...policy.hidden]));
  const hits = hashes.some((h) => indexed.has(h))
    ? [true]
    : canaryHits(
        [...texts].map(([key, text]) => ({
          kind: "manifest" as const,
          hash: hashOfKey(key) ?? sha256Of(text),
          text,
        })),
        { hiddenIds: policy.hidden, hiddenKeys: policy.hiddenKeys, redactor },
      );
  if (hits.length) {
    opts.log?.(
      `release ${db.seq} was committed but names a hidden home or an erased value: left off the site`,
    );
    return null;
  }
  await store.put(
    liveKey(slug),
    liveText(
      slug,
      db.seq,
      { url: db.manifest_url, sha256: db.manifest_sha256, bytes: manifest.length },
      Number(db.high_water_seq),
    ),
    "application/json",
  );
  opts.log?.(`release ${db.seq} was committed but its live file was not written: finished now`);
  return db.seq;
}

/**
 * Takes the files of every release that names a hidden home off the public store. The private record (the index
 * of which file held which entity, and the releases themselves) stays in the database. Files the live release
 * holds are never touched; the canary scan has already kept hidden homes out of those.
 */
export async function purgeHiddenFiles(
  sql: Sql,
  store: Store,
  hiddenIds: Iterable<string>,
  keep: ReadonlySet<string>,
  log?: (m: string) => void,
  /** The town's slug: its stored lookups of reusable files lose every entry naming a hidden home too. */
  slug?: string,
): Promise<number> {
  const hidden = [...hiddenIds];
  if (slug) await pruneReuseIndexes(store, slug, hidden);
  if (!store.delete) return 0;
  const hashes = (await blobHashesFor(sql, hidden)).filter((h) => !keep.has(h));
  const PER_BATCH = 32;
  for (let i = 0; i < hashes.length; i += PER_BATCH)
    await Promise.all(
      hashes
        .slice(i, i + PER_BATCH)
        .flatMap((h) => [`data/blobs/${h}.json`, `data/blobs/${h}.bin`])
        .map((k) => store.delete!(k)),
    );
  if (hashes.length) log?.(`${hashes.length} older files naming a hidden home taken off the site`);
  return hashes.length;
}
