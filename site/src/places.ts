// Every place in the page that a link opens, and the one module that reads and writes the address.
// `main.ts` reads `location.search` nowhere else. The table below is the list: docs/links.md is made from it,
// and tests/guards/links.test.ts fails when a panel, dialog, view or mode of the page is in neither an
// entry's `covers` nor given a written reason here.
// An address holds an id and never a house number, a street or a person; opening one changes no data.
import type { CameraSpec } from "@opentown/contracts";

export type PlaceKind = "page" | "view" | "card" | "panel" | "setting" | "mode" | "test switch";

export interface Place {
  /** What a person would call it. */
  name: string;
  kind: PlaceKind;
  /** The address it has, as written in docs. */
  address: string;
  /** The address key it is carried in, or null when it has none. */
  key: string | null;
  /** The parts of the page this entry stands for: `dialog:<id>`, `panel:<id>`, `view:<name>`, `mode:<feature id>`. */
  covers: string[];
  /** Why there is no link, when there is none: a place without a key must say. */
  reason?: string;
}

export const PLACES: Place[] = [
  { name: "The list of towns", kind: "page", address: "/", key: null, covers: [] },
  { name: "A town, an area", kind: "page", address: "/<town>, /<town>/<area>", key: null, covers: [] },
  {
    name: "A spot and a direction",
    kind: "page",
    address: "?camera=<spot>&exact=1",
    key: "camera",
    covers: ["view:street"],
  },
  { name: "The map view", kind: "view", address: "?view=map", key: "view", covers: ["view:map"] },
  {
    name: "A building with its card open",
    kind: "card",
    address: "?thing=<its id>",
    key: "thing",
    covers: ["panel:inspect"],
  },
  {
    name: "The sources panel",
    kind: "panel",
    address: "?panel=sources",
    key: "panel",
    covers: ["dialog:credits"],
  },
  {
    name: "A time of day",
    kind: "setting",
    address: "?time=now or ?time=<ISO time>",
    key: "time",
    covers: [],
  },
  {
    name: "A year of the town",
    kind: "setting",
    address: "?year=<four-digit year>",
    key: "year",
    covers: [],
  },
  { name: "Night", kind: "setting", address: "?light=dark", key: "light", covers: [] },
  { name: "The speed page", kind: "page", address: "?perf=1", key: "perf", covers: ["panel:perf-box"] },
  {
    name: "Saved places",
    kind: "panel",
    address: "none",
    key: null,
    covers: ["panel:places-list"],
    reason:
      "The list is kept on the device only, one per town, and is never in an address. A place that is a house opens with `?thing=` and its view with `?camera=`, as any link does.",
  },
  {
    name: "Settings",
    kind: "panel",
    address: "none",
    key: null,
    covers: [],
    reason:
      "The menu opens from the last row of the saved places list and its choices are kept on the device only, never in an address.",
  },
  {
    name: "Saved places carried in a link",
    kind: "setting",
    address: "#places=<the list>",
    key: null,
    covers: [],
    reason:
      "Written by Copy my places and carried after the #, which a browser never sends to a server; opening it offers to add the places.",
  },
  {
    name: "A way of getting around",
    kind: "mode",
    address: "?go=<mode>",
    key: "go",
    covers: [
      "mode:walk",
      "mode:row",
      "mode:bike",
      "mode:car",
      "mode:drone",
      "mode:paddle",
      "panel:pads",
      "panel:mode-switch",
      "panel:mode-menu",
    ],
  },
  {
    name: "The round map",
    kind: "panel",
    address: "none",
    key: null,
    covers: ["mode:minimap"],
    reason:
      "It is a small map over the street that shows where the walker is, so it needs no link of its own; a tap on it opens the map view, which has its own (?view=map).",
  },
  // Each way of getting around adds its id to the entry above (`mode:<id>` in `covers`) when it is built.
  ...[
    "render",
    "phone",
    "showcase",
    "era_level",
    "perfstable",
    "firstframems",
    "noworker",
    "stream_over",
    "stream_reach",
    "sky_color",
    "chrome",
  ].map(
    (key): Place => ({
      name: `Test switch ${key}`,
      kind: "test switch",
      address: `?${key}=…`,
      key,
      covers: [],
      reason: "A switch for tests and proofs; a link the page writes never carries it.",
    }),
  ),
];

/** The table as a markdown page; docs/links.md holds exactly this. */
export function linksDoc(): string {
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  const rows = PLACES.map(
    (p) =>
      `| ${cell(p.name)} | ${p.kind} | ${p.key ? `\`${cell(p.address)}\`` : cell(p.address)} | ${cell(p.reason ?? "")} |`,
  );
  return [
    "# Links",
    "",
    "Every important place in Open Town opens from a link. This page is made from the table in",
    "`site/src/places.ts`; `tests/guards/links.test.ts` prints the page to write when it drifts, and fails",
    "when a panel, dialog, view or mode of the page has neither an address nor a written reason.",
    "",
    "An address holds an id and never a house number, a street or a person. Opening one changes no data.",
    "",
    "| Place | Kind | Address | Why there is no link |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "## How the address follows the page",
    "",
    "- Opening a card or the sources panel, or switching view, adds a step to the back button; back closes it.",
    "- Walking only replaces the current step, and only after the walker has stood still for a second.",
    "- `?thing=` with no `camera` opens the town at the building, wherever it is (the release says where a published building stands, in files read only for such a link), and stands the walker on the nearest street in front of it, facing it, once it is in; with a camera, the camera wins.",
    "- A thing the page did not load, whether it never existed or is held back, gets one sentence: the same for both.",
    "- An unknown town or area says so and links to the list of towns.",
    "- A link with its own camera, house, area or map view wins over the saved place the town opens on.",
    "- A link the page writes keeps `time` and `light` and drops the test switches and `perf`.",
    "- `?go=<mode>` opens in that way of getting around when the town lists it and the page has it, and is ignored when not; walking is how every page opens, so the page writes no `go` for it. A boat starts at the nearest start point in the town's data; leaving it puts the walker on the shore. A drone starts at the spot, and at the town's set height above roofs and set distance from house walls when the spot is closer to a house than that, so a link never gets a closer look than flying does; landing puts the walker down and takes `go` out of the address. `?year=` opens the time-lapse on that year (the page has no button for it); leaving the controls drops it.",
    "",
  ].join("\n");
}

/** A year worth opening: a whole number in a sane range, else nothing. */
const readYear = (raw: string | null): number | null => {
  const n = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(n) && n >= 1600 && n <= 2200 ? n : null;
};

/** A feature id in the form ids have (lower case letters, digits and hyphens), else nothing. */
const readGo = (raw: string | null): string | null =>
  raw && /^[a-z][a-z0-9-]{0,31}$/.test(raw) ? raw : null;

export interface Address {
  town: string | undefined;
  area: string | undefined;
  /** The raw `camera` text, for `scenes` and for a start camera. */
  camera: string | null;
  exact: boolean;
  view: "street" | "map";
  thing: string | null;
  panel: "sources" | null;
  time: string | null;
  /** The way of getting around to open in (`?go=<mode>`), as a feature id, or null. Whether it is there is for the page to say. */
  go: string | null;
  /** The calendar year the time-lapse opens on, or null. */
  year: number | null;
  light: "light" | "dark";
  /** The saved places a link carried after the `#` (`#places=<text>`), or null. */
  savedPlaces: string | null;
  /** Test switches, read by name. */
  switches: { get(key: string): string | null };
}

/** What the address says. The only reader of `location.search` and `location.pathname`. */
export function readAddress(
  search = location.search,
  pathname = location.pathname,
  hash = typeof location === "undefined" ? "" : location.hash,
): Address {
  const p = new URLSearchParams(search);
  const [town, area] = pathname.split("/").filter(Boolean);
  return {
    town,
    area,
    camera: p.get("camera"),
    exact: p.get("exact") === "1",
    view: p.get("view") === "map" ? "map" : "street",
    thing: p.get("thing") || null,
    panel: p.get("panel") === "sources" ? "sources" : null,
    time: p.get("time"),
    go: readGo(p.get("go")),
    year: readYear(p.get("year")),
    light: p.get("light") === "dark" ? "dark" : "light",
    savedPlaces: new URLSearchParams(hash.replace(/^#/, "")).get("places") || null,
    switches: { get: (key) => p.get(key) },
  };
}

export interface Where {
  view: "street" | "map";
  thing?: string | null;
  panel?: "sources" | null;
  camera?: CameraSpec | null;
  year?: number | null;
  /** The way of getting around now; null (or "walk", how every page opens) writes nothing. */
  go?: string | null;
}

/** The address for a state of the page: this town and area, `time` and `light` kept, test switches dropped. */
export function writeAddress(where: Where, search = location.search, pathname = location.pathname): string {
  const now = new URLSearchParams(search);
  const out = new URLSearchParams();
  // Only `time` and `light` carry over; every test switch, and anything else, is left behind.
  for (const k of ["time", "light"]) if (now.has(k)) out.set(k, now.get(k)!);
  if (where.view === "map") out.set("view", "map");
  if (where.camera) {
    out.set("camera", JSON.stringify(where.camera));
    out.set("exact", "1");
  }
  if (where.thing) out.set("thing", where.thing);
  if (where.panel) out.set("panel", where.panel);
  if (where.year) out.set("year", String(where.year));
  if (where.go && where.go !== "walk") out.set("go", where.go);
  const q = out.toString();
  return `${pathname}${q ? `?${q}` : ""}`;
}

/** The link "Copy my places" writes: this page's town and area, with the list after the `#` and nothing else. */
export function savedPlacesLink(
  encoded: string,
  pathname = location.pathname,
  origin = location.origin,
): string {
  return `${origin}${pathname}#places=${encoded}`;
}

/** Takes the carried list off the address once it has been offered, so a reload does not offer it again. */
export function forgetSavedPlacesInAddress(): void {
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
}
