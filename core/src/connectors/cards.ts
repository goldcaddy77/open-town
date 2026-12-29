// Property cards: one public page of building facts per home, read slowly and kept on disk.
//
// What is read is a fixed list of building fields from two pages per account (exterior and interior).
// Owner, sale, value and mailing fields are never looked for: a page is reduced to the labels below
// before anything is stored, cached or logged, and the page text itself goes nowhere. The card's
// photo and sketch are never requested. A card is fetched once; a rerun reads the cache.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Connector, SourceRecord } from "./index";

/** Field name -> the labels a page may show it under (compared in lower case, without a colon). */
export const EXTERIOR_LABELS: Record<string, string[]> = {
  house_color: ["house color", "exterior color", "color"],
  siding: ["primary exterior siding", "siding", "exterior siding", "exterior wall"],
  frame: ["frame"],
  storeys: ["story height", "stories", "storeys"],
  roof_structure: ["roof structure"],
  roof_cover: ["roof cover"],
  foundation: ["foundation"],
  living_units: ["living units"],
};
export const INTERIOR_LABELS: Record<string, string[]> = {
  basement_garages: ["# basement garages", "basement garages", "number of basement garages", "bsmt garages"],
};
/** Every field this connector can ever emit; a mapped field outside it is simply never present. */
export const CARD_FIELDS = [...Object.keys(EXTERIOR_LABELS), ...Object.keys(INTERIOR_LABELS)];

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&nbsp;": " ",
  "&quot;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};
const cellText = (html: string) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
/** A value is a short plain word or number; anything else is dropped rather than stored. */
const SAFE_VALUE = /^[A-Za-z0-9][A-Za-z0-9 /.,&'()+-]{0,39}$/;

/** Fields that must be plain numbers; a placeholder such as "N/A" is no value and is listed as missing. */
const NUMERIC: Record<string, RegExp> = {
  storeys: /^\d+(?:\.\d+)?$/,
  living_units: /^\d+$/,
  basement_garages: /^\d+$/,
};
/** What a page shows for a value it does not have. */
const PLACEHOLDER = /^n\s*\/\s*a$/i;

/**
 * The roll's story height: a number, then sometimes a letter. A (attic) and T (a finished top floor
 * counted whole) add nothing; H (half) adds a half. A plain number is kept as written.
 */
export function storeysOf(raw: string): string | undefined {
  const t = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(t)) return t;
  const m = /^(\d+)([ATHath])$/.exec(t);
  if (!m) return undefined;
  return m[2]!.toUpperCase() === "H" ? String(Number(m[1]) + 0.5) : String(Number(m[1]));
}

export interface CardPage {
  /** The allowed fields the page gave. */
  fields: Record<string, string>;
  /** How many known labels the page showed, with a value or without. Zero: a page this reader does not understand. */
  known: number;
}

/**
 * The allowed fields of one page. A label and its value come from a definition list (a `dt` and the
 * `dd` after it) or from a table row (the cell after a known label, in the same row). Only innermost
 * cells count (a layout table wrapping a data table adds no text to a label), and a label at the end
 * of a row never reads the next row. A placeholder or an empty value is no value. Nothing else is kept.
 */
export function readCardPage(html: string, labels: Record<string, string[]>): CardPage {
  const wanted = new Map<string, string>();
  for (const [field, names] of Object.entries(labels)) for (const n of names) wanted.set(n, field);
  const norm = (c: string) => c.toLowerCase().replace(/\s*:\s*$/, "");
  const out: Record<string, string> = {};
  let known = 0;
  const take = (label: string, raw: string) => {
    const field = wanted.get(norm(label));
    if (!field) return;
    known++;
    if (field in out) return;
    if (wanted.has(norm(raw)) || PLACEHOLDER.test(raw) || !SAFE_VALUE.test(raw)) return;
    const value = field === "storeys" ? storeysOf(raw) : raw;
    if (value === undefined || (NUMERIC[field] && !NUMERIC[field]!.test(value))) return;
    out[field] = value;
  };

  for (const m of html.matchAll(
    /<dt\b[^>]*>((?:(?!<dt\b)[\s\S])*?)<\/dt\s*>\s*<dd\b[^>]*>([\s\S]*?)<\/dd\s*>/gi,
  ))
    take(cellText(m[1]!), cellText(m[2]!));

  // Each cell takes the id of its exact enclosing <tr> (a stack, so a nested table's row never reaches
  // a sibling outer cell); a cell outside any row gets an id no other cell shares.
  const stack: number[] = [];
  const rowAt = new Map<number, number>();
  let nextRow = 1;
  let loose = 0;
  // A table remembers how deep the row stack was when it opened, so </table> drops any row left unclosed inside it.
  const tableDepth: number[] = [];
  for (const e of html.matchAll(/<table\b|<\/table\s*>|<tr\b|<\/tr\s*>|<t[dh]\b/gi)) {
    const t = e[0].toLowerCase();
    if (t === "<table") tableDepth.push(stack.length);
    else if (t.startsWith("</table")) stack.length = tableDepth.pop() ?? stack.length;
    else if (t === "<tr") stack.push(nextRow++);
    else if (t.startsWith("</")) stack.pop();
    else rowAt.set(e.index!, stack.length ? stack[stack.length - 1]! : --loose);
  }
  const cells = [...html.matchAll(/<t[dh]\b[^>]*>((?:(?!<t[dh]\b)[\s\S])*?)<\/t[dh]>/gi)].map((m) => ({
    text: cellText(m[1]!),
    row: rowAt.get(m.index!)!,
  }));
  for (let i = 0; i < cells.length; i++) {
    if (!wanted.has(norm(cells[i]!.text))) continue;
    const next = cells[i + 1];
    if (next && next.row === cells[i]!.row) take(cells[i]!.text, next.text);
    else known++;
  }
  return { fields: out, known };
}

export const parseCardPage = (html: string, labels: Record<string, string[]>): Record<string, string> =>
  readCardPage(html, labels).fields;

interface CardFile {
  account: string;
  /** The day the pages were read. */
  read: string;
  fields: Record<string, string>;
}

export interface CardDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  /** Wait between two requests to the site. */
  delayMs: () => number;
  sleep: (ms: number) => Promise<void>;
  cacheDir: (packDir: string) => string;
  today: () => string;
}

const ACCOUNT = /^\d{1,12}$/;

export function createCardConnector(deps: CardDeps): Connector {
  return {
    async fetch(source, { fields, packDir }) {
      if (!fields.length) throw new Error(`source ${source.key}: empty field allowlist`);
      const base = source.url!.replace(/\/+$/, "");
      const list = JSON.parse(readFileSync(join(packDir, source.path!), "utf8")) as {
        features?: { properties?: { account?: unknown }; geometry?: SourceRecord["geometry"] }[];
      };
      // Scoped by site, so two towns sharing one cache folder never see each other's accounts.
      const cacheDir = join(
        deps.cacheDir(packDir),
        createHash("sha256").update(base).digest("hex").slice(0, 12),
      );
      const wait = { first: true };
      const get = async (page: "Exterior" | "Interior", account: string): Promise<string | null> => {
        // The account is digits only, so nothing but a number reaches the address.
        const url = `${base}/${page}.asp?AccountNumber=${account}&Card=1`;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (!wait.first) await deps.sleep(deps.delayMs() * (attempt + 1));
          wait.first = false;
          try {
            const res = await deps.fetchFn(url, {
              headers: { "user-agent": "open-town/0.1 (+https://github.com/goldcaddy77/open-town)" },
              signal: AbortSignal.timeout(20000),
            });
            if (res.status === 404) return null;
            if (res.ok) return await res.text();
          } catch {
            // Fall through to the next attempt; the message could hold the address, which is harmless, but the page never.
          }
        }
        return null;
      };

      const records: SourceRecord[] = [];
      const missing: Record<string, string[]> = {};
      const asked = CARD_FIELDS.filter((k) => fields.includes(k));
      const note = (field: string, account: string) => (missing[field] ??= []).push(account);
      const seen = new Set<string>();
      let latest = "";
      let unread = 0;
      for (const f of list.features ?? []) {
        const account = String(f.properties?.account ?? "").trim();
        if (!ACCOUNT.test(account) || seen.has(account) || !f.geometry) continue;
        seen.add(account);
        const file = join(cacheDir, `${account}.json`);
        let card: CardFile | null = existsSync(file)
          ? (JSON.parse(readFileSync(file, "utf8")) as CardFile)
          : null;
        if (card) {
          // A file from an earlier reader may hold a placeholder as a word, or nothing at all: neither counts.
          for (const [k, v] of Object.entries(card.fields)) if (PLACEHOLDER.test(v)) delete card.fields[k];
          if (!Object.keys(card.fields).length) card = null;
        }
        if (!card) {
          const [ext, int] = [await get("Exterior", account), await get("Interior", account)];
          if (ext === null && int === null) {
            // Nothing readable: not cached, so a later run tries again.
            for (const k of asked) note(k, account);
            continue;
          }
          const pages = [
            ext === null ? null : readCardPage(ext, EXTERIOR_LABELS),
            int === null ? null : readCardPage(int, INTERIOR_LABELS),
          ];
          // A page with none of the known labels is not an empty card: nothing is kept, and the run says so.
          if (pages.some((p) => p && p.known === 0)) {
            unread++;
            for (const k of asked) note(k, account);
            continue;
          }
          card = {
            account,
            read: deps.today(),
            fields: { ...pages[0]?.fields, ...pages[1]?.fields },
          };
          // A page that could not be read is tried again next run, so a lapse never sticks; so is a
          // card with nothing on it yet, which is read again once the town fills it in.
          if (ext !== null && int !== null && Object.keys(card.fields).length) {
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(file, `${JSON.stringify(card)}\n`);
          }
        }
        if (card.read > latest) latest = card.read;
        for (const k of asked) if (!(k in card.fields)) note(k, account);
        const props: Record<string, unknown> = { account };
        for (const k of fields) if (k in card.fields) props[k] = card.fields[k];
        records.push({ props, geometry: f.geometry });
      }
      if (unread)
        throw new Error(
          `source ${source.key}: ${unread} account${unread === 1 ? "" : "s"} could not be read: the page has none of the known labels`,
        );
      return {
        records,
        editedAt: latest ? new Date(`${latest}T00:00:00Z`) : null,
        retrievedAt: new Date(),
        rawSha256: createHash("sha256").update(JSON.stringify(records)).digest("hex"),
        missing,
      };
    },
  };
}

/** One request every few seconds by default; OPENTOWN_CARD_DELAY_MS changes it, OPENTOWN_CARD_CACHE_DIR moves the cache. */
export const propertyCards = createCardConnector({
  fetchFn: (url, init) => fetch(url, init),
  delayMs: () => {
    const n = Number(process.env.OPENTOWN_CARD_DELAY_MS);
    return process.env.OPENTOWN_CARD_DELAY_MS?.trim() && Number.isFinite(n) && n >= 0 ? n : 3000;
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  cacheDir: (packDir) => process.env.OPENTOWN_CARD_CACHE_DIR ?? join(packDir, ".card-cache"),
  today: () => new Date().toISOString().slice(0, 10),
});
