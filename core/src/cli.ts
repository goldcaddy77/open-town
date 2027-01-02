#!/usr/bin/env bun
// opentown: the command line for running a town from its packs to a published site.
//
//   opentown db provision                     create the database if missing, enable PostGIS, migrate
//   opentown sync [--packs DIR]... [--reviewed ID]...   install every pack found, ingest what is new, link; a load that
//                                            would close, replace or split a house, or move an id, is held and listed
//                                            under heldForReview with the list's ID: name it here once it has been looked at
//   opentown check-pack DIR --town ID         what loading a pack folder would do, nothing kept: per key, how it differs
//                                            from the standing facts as strong or stronger, and why sync would hold it
//   opentown house export --town ID --home LABEL [--out FILE]   one home's building as a house file
//   opentown house check|compose|elevation|review FILE   the house composer on a JSON file, no database
//   opentown house route FILE --home LABEL --part ID      where a fix to an inherited part goes
//   opentown house promote FILE --home LABEL --plan ID    a checked home turned into a plan (prints, writes nothing)
//   opentown terms [--packs DIR]...          every source with its license, what a public release may carry, and what its card still lacks
//   opentown terms --published PACK/SOURCE    every published file a source's facts are in (needs the database)
//   opentown resolve [--town ID]              claims to resolved values, estimates and checks
//   opentown publish [--town ID] [--packs DIR]... [--private-copy] [--partial]   write a release to ARTIFACT_STORE_URL and flip live.json;
//                                            a private copy also carries sources a public release leaves out
//   opentown plan-candidates FILE [--json]  groups of look-alike homes as one plan, with the proof still missing (writes nothing)
//   opentown rule-diff [--town ID] [--json]    every standing fact that switches under the new evidence order, by key and pair of
//                                              sources; writes nothing. `sync` refuses the first release until it is named reviewed
//   opentown flagged [--town ID]             seen corrections in conflict or retired, outlines and facts older than the house, newer outlines a finished house keeps out
//   opentown scorecard [--town ID] [--json] [--list COUNT --town ID [--limit N]]   how clean the joined town is: what is not joined, what is in dispute;
//                                            --list prints the stable keys behind one count and needs --town (writes nothing)
//   opentown things --town SLUG              the town's things as JSON: id, stable_key, kind, x, y and what is known
//   opentown trace [--town ID]               by kind, how many current facts have a source, a license, a true date,
//                                            an unknown date and inputs; lists the facts that have neither a source nor inputs
//   opentown clean-estimates [--dry-run]      delete estimate rows nothing refers to; prints the claims table size before and after
//   opentown backfill-intervals [--dry-run] [--remap-source OLD=NEW]... [--vacuum-full]
//                                             collapse duplicate claim, outline and link rows into intervals and
//                                             backfill the world events; back the database up first
//   opentown restore-dates --from BACKUP_URL [--dry-run] [--remap-source OLD=NEW]...
//                                             put the dates, sources and notes the backfill folded away back on the
//                                             surviving rows, read from a backup taken before it
//   opentown revoke NAME@VERSION --reason R   withdraw a pack version, closing its facts (kept as history); refused when
//                                            a later version of the pack has loaded (then resolve and publish)
//   opentown remove-pack NAME --reason R      take a whole pack out, so each town ends as if it had never been loaded;
//                                            refused, with the list, when other data rests on it
//   opentown detach --town ID --source KEY --record LAYER/ID --reason R [--reviewed ID]...   take one record off the thing it was wrongly
//                                            matched to, with its facts, and match it again
//   opentown retract --town ID --claim ID... --reason R   close claims at a new world event; the past keeps them
//   opentown hide --town ID (--alias NS:ID | --address TEXT) --reason TEXT [--whole-building] [--out FILE]
//   opentown show --town ID (--alias NS:ID | --address TEXT) [--out FILE]
//   opentown erase --town ID (--claim ID | --claim-key KEY --value JSON | --address TEXT | --alias NS:ID)   (an address or a home is refused: use hide)
//                  --reason R [--out FILE]   delete a fact and all derived from it for good; keeps only a keyed
//                                            hash; writes {"hashes": [...]}, the blobs to purge, to FILE or stdout
//   opentown card-accounts --town ID --out FILE   the property-card accounts of the published areas
//   opentown build-site --out DIR [--data-url ADDRESS]   all of the above into DIR, plus the site shell; with an
//                  address, only the page, which reads its data from there (publish to that store with `publish`)
//
// Environment: DATABASE_URL (required), OPENTOWN_PACK_DIRS (extra pack directories, separated by
// ":"), ARTIFACT_STORE_URL (file:///path or s3://bucket/prefix), OPENTOWN_CACHE_DIR (optional cache
// of raw source responses), OPENTOWN_NOINDEX=1 (ask search engines not to index the site),
// OPENTOWN_SITE_URL (the live site, whose page version a publish checks before going live),
// OPENTOWN_REDACTION_KEY (the HMAC secret for erasures; needed once a town has any),
// OPENTOWN_HIGH_WATER_SEQ (a floor for new world event numbers, for a database restored from a backup).
import { writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { parseRemaps, runBackfill } from "./backfill";
import { assertOutsideCheckout, cardAccounts } from "./card-accounts";
import { checkPack, formatCheckPack } from "./check-pack";
import { connect, provision } from "./db";
import { cleanEstimates } from "./estimate-cleanup";
import { withTownLocks } from "./lock";
import { discoverPacks } from "./packs";
import {
  type EraseTarget,
  eraseTarget,
  type HideTarget,
  hideHome,
  purgeManifest,
  retractClaims,
  showHome,
} from "./privacy";
import { publishedAreaCount, publishTown, withdrawTown } from "./publish";
import { listThings } from "./publish/corrections";
import { livePageFromSite, writeTownList } from "./publish/live";
import { flaggedReport, formatScorecard, scorecard, scorecardKeys } from "./report";
import { resolveTown } from "./resolve";
import { formatRuleDiff, ruleDiffReport } from "./resolve/rule-diff";
import { restoreDates } from "./restore-dates";
import { noindexFromEnv, storeFromUrl } from "./store";
import { refuseUnreviewedRuleDiff, revokePackVersion, syncPacks } from "./sync";
import { formatTerms, publishedFilesOf, termsReport } from "./terms";
import { formatTrace, linkTrace, traceReport } from "./trace";
import { detachRecord, RemoveRefused, removePack } from "./withdraw";

const REPO = resolvePath(import.meta.dir, "../..");

export function packDirs(extra: string[] = []): string[] {
  const env = (process.env.OPENTOWN_PACK_DIRS ?? "").split(":").filter(Boolean);
  return [resolvePath(REPO, "packs"), ...env, ...extra].map((d) => resolvePath(d));
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function args_(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name && args[i + 1]) out.push(args[++i]!);
  return out;
}

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("set DATABASE_URL");
  return url;
}

const log = (m: string) => console.error(m);

async function towns(sql: ReturnType<typeof connect>, only?: string): Promise<string[]> {
  const rows = await sql<
    { id: string }[]
  >`SELECT id FROM towns WHERE ${only ?? null}::text IS NULL OR id = ${only ?? null}
    OR slug = ${only ?? null} ORDER BY id`;
  if (only && !rows.length) throw new Error(`no town ${only}`);
  return rows.map((r) => r.id);
}

/** The live page's version from the site the data is for (`OPENTOWN_SITE_URL`); none when the site ships with the data. */
const livePageOfEnv = () =>
  process.env.OPENTOWN_SITE_URL ? livePageFromSite(process.env.OPENTOWN_SITE_URL) : undefined;

/**
 * What a run locks: the slug of each town it touches (the named one, or every town there is), and `*` when it is
 * not limited to one town. A town not made yet is locked under the name given, which is its slug, so a run on a
 * fresh database and a run on a later one take the same lock. Never an empty set.
 */
export async function lockNames(sql: ReturnType<typeof connect>, only?: string): Promise<string[]> {
  const rows = await sql<
    { slug: string }[]
  >`SELECT slug FROM towns WHERE ${only ?? null}::text IS NULL OR id::text = ${only ?? null}
    OR slug = ${only ?? null} ORDER BY slug`;
  const slugs = rows.map((r) => r.slug);
  if (only) return slugs.length ? slugs : [only];
  return [...slugs, "*"];
}

/** Load, resolve and publish share one lock per town: the second run waits here until the first is done. */
export const lockedRun = <T>(
  sql: ReturnType<typeof connect>,
  only: string | undefined,
  fn: () => Promise<T>,
) => lockNames(sql, only).then((names) => withTownLocks(sql, names, fn));

export async function runPipeline(opts: {
  packs: string[];
  store: string;
  town?: string;
  reviewed?: string[];
}) {
  const url = databaseUrl();
  const p = await provision(url);
  if (p.created) log(`created database`);
  if (p.applied.length) log(`migrations: ${p.applied.join(", ")}`);
  const sql = connect(url);
  try {
    // One run at a time per town: the second waits here until the first has published.
    return await lockedRun(sql, opts.town, async () => {
      const s = await syncPacks(sql, opts.packs, log, { reviewed: opts.reviewed });
      log(
        `sync: ${s.installed.length} installed, ${s.ingested.length} ingested, ${s.held.length} held, ${s.links} links`,
      );
      const out = [];
      for (const t of await towns(sql, opts.town)) {
        const r = await resolveTown(sql, t, log);
        log(
          `resolve ${t}: ${r.entities} entities, ${r.values} values, ${r.flagged} flagged, ${r.retired} corrections retired, ${r.conflicts} in conflict`,
        );
        if (!(await publishedAreaCount(sql, t))) {
          const [row] = await sql`SELECT live_release_id IS NOT NULL AS live FROM towns WHERE id = ${t}`;
          // An area taken down must come off the web, not linger at its last release.
          if (row?.live) {
            await withdrawTown(sql, t, storeFromUrl(opts.store));
            log(`publish ${t}: no published area, withdrawn`);
          } else log(`publish ${t}: skipped, no published area`);
          continue;
        }
        const pub = await publishTown(sql, t, storeFromUrl(opts.store), log, {
          packDirs: opts.packs,
          livePage: livePageOfEnv(),
        });
        log(`publish ${t}: release ${pub.seq}, ${(pub.bytes / 1024).toFixed(0)} KB`);
        out.push({ town: t, ...pub });
      }
      const store = storeFromUrl(opts.store);
      await writeTownList(sql, store);
      if (noindexFromEnv()) await store.put("robots.txt", "User-agent: *\nDisallow: /\n", "text/plain");
      return out;
    });
  } finally {
    await sql.end();
  }
}

async function main(argv: string[]) {
  const [cmd, sub, ...rest] = argv;
  const all = [sub, ...rest].filter((x): x is string => !!x);
  switch (cmd) {
    case "house": {
      if (sub === "export") {
        const town = arg(rest, "--town");
        const home = arg(rest, "--home");
        const out = arg(rest, "--out");
        if (!town || !home)
          throw new Error("usage: opentown house export --town ID --home LABEL [--out FILE]");
        const { exportHouse } = await import("./house-export");
        const sql = connect(databaseUrl());
        try {
          const [t] = await towns(sql, town);
          const text = `${JSON.stringify(await exportHouse(sql, t!, home), null, 2)}\n`;
          if (out) writeFileSync(resolvePath(out), text);
          else process.stdout.write(text);
        } finally {
          await sql.end();
        }
        return;
      }
      const { run } = await import("./compose/house-cli");
      const r = run(sub, rest);
      process.stdout.write(r.out);
      if (r.code) process.exit(r.code);
      return;
    }
    case "plan-candidates": {
      const { runPlanCandidates } = await import("./compose/plan-candidates");
      const r = runPlanCandidates(all);
      process.stdout.write(r.out);
      if (r.code) process.exit(r.code);
      return;
    }
    case "db": {
      if (sub !== "provision") throw new Error("usage: opentown db provision");
      const r = await provision(databaseUrl());
      log(`${r.created ? "created" : "exists"}; applied: ${r.applied.join(", ") || "none"}`);
      return;
    }
    case "sync": {
      const sql = connect(databaseUrl());
      try {
        const r = await lockedRun(sql, undefined, () =>
          syncPacks(sql, packDirs(args_(all, "--packs")), log, { reviewed: args_(all, "--reviewed") }),
        );
        console.log(JSON.stringify(r, null, 2));
      } finally {
        await sql.end();
      }
      return;
    }
    case "check-pack": {
      const dir = sub && !sub.startsWith("--") ? sub : undefined;
      const town = arg(all, "--town");
      if (!dir || !town) throw new Error("usage: opentown check-pack DIR --town ID");
      const sql = connect(databaseUrl());
      try {
        process.stdout.write(formatCheckPack(await checkPack(sql, resolvePath(dir), town, log)));
      } finally {
        await sql.end();
      }
      return;
    }
    case "terms": {
      const published = arg(all, "--published");
      if (published) {
        const [pack, source] = published.split("/");
        if (!pack || !source) throw new Error("usage: opentown terms --published PACK/SOURCE");
        const sql = connect(databaseUrl());
        try {
          for (const f of await publishedFilesOf(sql, pack, source)) console.log(f);
        } finally {
          await sql.end();
        }
        return;
      }
      console.log(formatTerms(termsReport(discoverPacks(packDirs(args_(all, "--packs"))))));
      return;
    }
    case "resolve": {
      const sql = connect(databaseUrl());
      try {
        await lockedRun(sql, arg(all, "--town"), async () => {
          for (const t of await towns(sql, arg(all, "--town")))
            console.log(JSON.stringify(await resolveTown(sql, t, log)));
        });
      } finally {
        await sql.end();
      }
      return;
    }
    case "rule-diff": {
      // Every standing fact that would change between the old order and the new, by key and pair of sources. Writes nothing.
      const sql = connect(databaseUrl());
      try {
        for (const t of await towns(sql, arg(all, "--town"))) {
          const switches = await ruleDiffReport(sql, t);
          if (all.includes("--json")) console.log(JSON.stringify({ town: t, switches }, null, 2));
          else process.stdout.write(formatRuleDiff(t, switches));
        }
      } finally {
        await sql.end();
      }
      return;
    }
    case "flagged": {
      // The houses whose outline may be older than the house, hand-set tops replaced for sitting below the eave, and the corrections in conflict with the town.
      const sql = connect(databaseUrl());
      try {
        for (const t of await towns(sql, arg(all, "--town")))
          console.log(JSON.stringify({ town: t, ...(await flaggedReport(sql, t)) }, null, 2));
      } finally {
        await sql.end();
      }
      return;
    }
    case "scorecard": {
      // Counts of what is not joined and what is in dispute, per town. Reads only.
      const sql = connect(databaseUrl());
      try {
        const list = arg(all, "--list");
        const usage = "usage: opentown scorecard [--town ID] [--json] [--list COUNT --town ID [--limit N]]";
        if (all.includes("--list") && (!list || list.startsWith("--") || !arg(all, "--town")))
          throw new Error(usage);
        const limit = Number(arg(all, "--limit") ?? 200);
        if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a whole number above 0");
        for (const t of await towns(sql, arg(all, "--town"))) {
          if (list) {
            const found = await scorecardKeys(sql, t, list, limit);
            if (!found) throw new Error(`no count ${list} in the scorecard of ${t}; run opentown scorecard`);
            if (all.includes("--json"))
              console.log(JSON.stringify({ town: t, name: list, ...found }, null, 2));
            else {
              for (const k of found.keys) console.log(k);
              if (found.count > found.keys.length)
                console.log(`... ${found.count - found.keys.length} more (--limit)`);
            }
          } else if (all.includes("--json")) console.log(JSON.stringify(await scorecard(sql, t), null, 2));
          else process.stdout.write(formatScorecard(await scorecard(sql, t)));
        }
      } finally {
        await sql.end();
      }
      return;
    }
    case "publish": {
      const store = process.env.ARTIFACT_STORE_URL;
      if (!store) throw new Error("set ARTIFACT_STORE_URL");
      const sql = connect(databaseUrl());
      try {
        await lockedRun(sql, arg(all, "--town"), async () => {
          for (const t of await towns(sql, arg(all, "--town"))) {
            const { files, ...result } = await publishTown(sql, t, storeFromUrl(store), log, {
              packDirs: packDirs(args_(all, "--packs")),
              copy: all.includes("--private-copy") ? "private" : "public",
              partial: all.includes("--partial"),
              livePage: livePageOfEnv(),
            });
            console.log(JSON.stringify({ ...result, fileCount: files.length }));
          }
        });
      } finally {
        await sql.end();
      }
      return;
    }
    case "things": {
      // The town's things as JSON, with the id a tap on each gives; reads only.
      const town = arg(all, "--town");
      if (!town) throw new Error("usage: opentown things --town SLUG");
      const sql = connect(databaseUrl());
      try {
        const [id] = await towns(sql, town);
        console.log(JSON.stringify(await listThings(sql, id!)));
      } finally {
        await sql.end();
      }
      return;
    }
    case "trace": {
      const sql = connect(databaseUrl());
      try {
        for (const t of await towns(sql, arg(all, "--town")))
          process.stdout.write(
            `town ${t}\n${formatTrace(await traceReport(sql, t), await linkTrace(sql, t))}`,
          );
      } finally {
        await sql.end();
      }
      return;
    }
    case "clean-estimates": {
      const sql = connect(databaseUrl());
      try {
        console.log(JSON.stringify(await cleanEstimates(sql, !all.includes("--dry-run"))));
      } finally {
        await sql.end();
      }
      return;
    }
    case "backfill-intervals": {
      // Rows carrying a legacy source key get the new one, so rerun a pack under the new key afterwards.
      const r = await runBackfill(databaseUrl(), {
        remap: parseRemaps(args_(all, "--remap-source")),
        dryRun: all.includes("--dry-run"),
        vacuumFull: all.includes("--vacuum-full"),
        log,
      });
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    case "restore-dates": {
      const from = arg(all, "--from");
      if (!from) throw new Error("usage: opentown restore-dates --from BACKUP_URL [--dry-run]");
      const sql = connect(databaseUrl());
      const backup = connect(from);
      try {
        console.log(
          JSON.stringify(
            await restoreDates(sql, backup, {
              remap: parseRemaps(args_(all, "--remap-source")),
              dryRun: all.includes("--dry-run"),
              log,
            }),
            null,
            2,
          ),
        );
      } finally {
        await backup.end();
        await sql.end();
      }
      return;
    }
    case "revoke": {
      const [name, version] = (sub ?? "").split("@");
      const reason = arg(rest, "--reason");
      if (!name || !version || !reason) throw new Error("usage: opentown revoke NAME@VERSION --reason TEXT");
      const sql = connect(databaseUrl());
      try {
        const r = await revokePackVersion(sql, name, version, reason);
        log(
          `revoked ${name}@${version}: closed ${r.closed.claims} claims, ${r.closed.outlines} outlines and ${r.closed.links} links, kept as history; the pack stands on ${r.fellBackTo ?? "nothing"}`,
        );
      } finally {
        await sql.end();
      }
      return;
    }
    case "remove-pack": {
      const reason = arg(rest, "--reason");
      if (!sub || sub.startsWith("--") || !reason)
        throw new Error("usage: opentown remove-pack NAME --reason TEXT");
      const sql = connect(databaseUrl());
      try {
        const r = await removePack(sql, sub, reason);
        log(
          `removed ${r.pack}: closed ${r.closed.claims} claims, ${r.closed.outlines} outlines and ${r.closed.links} links, kept as history; ${r.aliasesDetached} ids detached; resolve and publish next`,
        );
      } catch (e) {
        if (e instanceof RemoveRefused) {
          console.error(e.message);
          process.exit(1);
        }
        throw e;
      } finally {
        await sql.end();
      }
      return;
    }
    case "detach": {
      const only = arg(all, "--town");
      const source = arg(all, "--source");
      const record = arg(all, "--record");
      const reason = arg(all, "--reason");
      if (!only || !source || !record || !reason)
        throw new Error(
          "usage: opentown detach --town ID --source KEY --record LAYER/ID --reason TEXT [--reviewed ID]...",
        );
      const sql = connect(databaseUrl());
      try {
        const [town] = await towns(sql, only);
        // Refuse before anything is closed: the sync that follows would refuse the same list.
        const reviewed = args_(all, "--reviewed");
        await refuseUnreviewedRuleDiff(
          sql,
          discoverPacks(packDirs(args_(all, "--packs"))),
          new Set(reviewed),
        );
        const r = await detachRecord(sql, { townId: town!, source, record, reason });
        log(
          `detached ${source} ${record} from ${r.entityId}: closed ${r.closed.claims} claims and ${r.closed.outlines} outlines, kept as history`,
        );
        // The load is marked unfinished: this sync matches the record again, with that thing ruled out.
        const s = await syncPacks(sql, packDirs(args_(all, "--packs")), log, { reviewed });
        console.log(JSON.stringify({ detached: r, sync: s }, null, 2));
      } finally {
        await sql.end();
      }
      return;
    }
    case "retract": {
      const only = arg(all, "--town");
      const reason = arg(all, "--reason");
      const claimIds = args_(all, "--claim");
      if (!only || !reason || !claimIds.length)
        throw new Error("usage: opentown retract --town ID --claim ID... --reason TEXT");
      const sql = connect(databaseUrl());
      try {
        const [t] = await towns(sql, only);
        console.log(JSON.stringify(await retractClaims(sql, { townId: t!, claimIds, reason })));
      } finally {
        await sql.end();
      }
      return;
    }
    case "hide":
    case "show": {
      const only = arg(all, "--town");
      const reason = arg(all, "--reason");
      const out = arg(all, "--out");
      const address = arg(all, "--address");
      const alias = arg(all, "--alias");
      const usage =
        cmd === "hide"
          ? "usage: opentown hide --town ID (--alias NS:ID | --address TEXT) --reason TEXT [--whole-building] [--out FILE]"
          : "usage: opentown show --town ID (--alias NS:ID | --address TEXT) [--out FILE]";
      if ([address, alias].filter((x) => x !== undefined).length > 1)
        throw new Error("give one target: --address or --alias");
      let target: HideTarget | undefined;
      if (address) target = { kind: "address", address };
      else if (alias && alias.indexOf(":") > 0 && alias.indexOf(":") < alias.length - 1)
        target = {
          kind: "alias",
          namespace: alias.slice(0, alias.indexOf(":")),
          externalId: alias.slice(alias.indexOf(":") + 1),
        };
      if (!only || !target || (cmd === "hide" && !reason)) throw new Error(usage);
      const sql = connect(databaseUrl());
      try {
        const [t] = await towns(sql, only);
        let hashes: string[] = [];
        // The town lock a publish holds: a file it is writing cannot slip past the list of files to purge.
        await lockedRun(sql, only, async () => {
          if (cmd === "hide") {
            const r = await hideHome(sql, {
              townId: t!,
              target,
              reason: reason!,
              wholeBuilding: all.includes("--whole-building"),
            });
            if (r.status === "others_in_building")
              throw new Error(
                `nothing changed: the building also holds ${r.others.length} other home(s): ${r.others
                  .map((o) => `${o.kind}:${o.stableKey}`)
                  .join(", ")}. Add --whole-building to hide the building with all of them.`,
              );
            hashes = r.hashes;
            log(
              r.status === "hidden"
                ? `hidden ${r.entityIds.length} thing(s); ${hashes.length} published files to purge`
                : "already hidden; nothing changed",
            );
            log("the reason is not stored: the table has no place for it");
            if (r.status === "hidden")
              log("resolve and publish next, then purge the listed files from the live site");
          } else {
            const r = await showHome(sql, { townId: t!, target });
            hashes = r.hashes;
            log(
              r.status === "shown"
                ? `shown again: ${hashes.length} published files may be served again; publish next`
                : "that home was not hidden; nothing changed",
            );
          }
        });
        const text = purgeManifest(hashes);
        if (out) writeFileSync(resolvePath(out), text);
        else process.stdout.write(text);
      } finally {
        await sql.end();
      }
      return;
    }
    case "erase": {
      const only = arg(all, "--town");
      const reason = arg(all, "--reason");
      const out = arg(all, "--out");
      const claim = arg(all, "--claim");
      const claimKey = arg(all, "--claim-key");
      const value = arg(all, "--value");
      const address = arg(all, "--address");
      const alias = arg(all, "--alias");
      let target: EraseTarget | undefined;
      if ([claim, claimKey, address, alias].filter((x) => x !== undefined).length > 1)
        throw new Error("give one target: --claim, --claim-key with --value, --address or --alias");
      if (claim) target = { kind: "claim", claimId: claim };
      else if (claimKey && value !== undefined)
        target = { kind: "claim_key", key: claimKey, value: JSON.parse(value) };
      else if (address) target = { kind: "address", address };
      else if (alias && alias.indexOf(":") > 0 && alias.indexOf(":") < alias.length - 1)
        target = {
          kind: "alias",
          namespace: alias.slice(0, alias.indexOf(":")),
          externalId: alias.slice(alias.indexOf(":") + 1),
        };
      if (!only || !reason || !target)
        throw new Error(
          "usage: opentown erase --town ID (--claim ID | --claim-key KEY --value JSON | --address TEXT | --alias NS:ID) --reason TEXT [--out FILE]. --address and any home, building or address named by --alias are refused: use `opentown hide`",
        );
      const sql = connect(databaseUrl());
      try {
        const [t] = await towns(sql, only);
        const r = await eraseTarget(sql, { townId: t!, target, reason });
        log(
          `erased ${r.claims} claims, ${r.geometryClaims} outlines, ${r.links} links; ${r.hashes.length} published blobs to purge`,
        );
        log("resolve and publish next, then purge the listed blobs from the live site");
        const text = purgeManifest(r.hashes);
        if (out) writeFileSync(resolvePath(out), text);
        else process.stdout.write(text);
      } finally {
        await sql.end();
      }
      return;
    }
    case "card-accounts": {
      const out = arg(all, "--out");
      const only = arg(all, "--town");
      if (!out || !only) throw new Error("usage: opentown card-accounts --town ID --out FILE");
      const target = assertOutsideCheckout(out);
      const sql = connect(databaseUrl());
      try {
        for (const t of await towns(sql, only)) {
          const list = await cardAccounts(sql, t);
          writeFileSync(target, `${JSON.stringify(list)}\n`);
          log(`${t}: ${list.features.length} accounts`);
        }
      } finally {
        await sql.end();
      }
      return;
    }
    case "build-site": {
      const out = arg(all, "--out");
      if (!out)
        throw new Error(
          "usage: opentown build-site --out DIR [--packs DIR]... [--data-url ADDRESS] [--reviewed ID]...",
        );
      const { buildSite } = await import("../../site/build");
      await buildSite({
        out: resolvePath(out),
        packs: packDirs(args_(all, "--packs")),
        town: arg(all, "--town"),
        dataUrl: arg(all, "--data-url"),
        reviewed: args_(all, "--reviewed"),
      });
      return;
    }
    default:
      console.error(readUsage());
      process.exit(cmd ? 1 : 0);
  }
}

function readUsage(): string {
  return "usage: opentown db provision | house | plan-candidates | sync | check-pack | resolve | flagged | rule-diff | scorecard | publish | things | trace | clean-estimates | backfill-intervals | restore-dates | revoke | remove-pack | detach | retract | hide | show | erase | terms | card-accounts | build-site   (see core/src/cli.ts)";
}

if (import.meta.main)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
