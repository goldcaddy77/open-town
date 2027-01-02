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
    name: "Walking",
    kind: "mode",
    address: "none",
    key: null,
    covers: ["mode:walk"],
    reason: "Walking is how every page opens, so it needs no link; where the walker stands is in the camera.",
  },
  {
    name: "Rowing",
    kind: "mode",
    address: "none",
    key: null,
    covers: ["mode:row", "panel:pads"],
    reason:
      "A boat starts at a start point in the town's data, so the page has no link into it; leaving the boat puts the walker on the shore, and a reload opens walking there. The oar pads are the mode's own controls.",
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
  {
    name: "Drone",
    kind: "mode",
    address: "?go=drone or ?go=drone&camera=<spot>&exact=1",
    key: "go",
    covers: ["mode:drone", "panel:modes", "panel:controls"],
  },
  // Each other way of getting around adds its own entry with its `?go=` link when it is built (bike, car).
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
    "- `?thing=` with no `camera` stands the walker where the thing can be seen, wherever it is in town (the release says where a published building stands, in files read only for such a link); with a camera, the camera wins.",
    "- A thing the page did not load, whether it never existed or is held back, gets one sentence: the same for both.",
    "- An unknown town or area says so and links to the list of towns.",
    "- A link the page writes keeps `time` and `light` and drops the test switches and `perf`.",
    "- `?go=drone` opens the town with the drone in the air at the `camera` in the link, or ready to take off at the usual",
    "  start when there is none. A spot too low or too close to a house is moved up to the drone's set limits,",
    "  and a spot past the area's edge is moved to the nearest road inside it (the flight also stops at the edge). Landing",
    "  takes `go` out of the address. An address without `go` loads none of the drone's code.",
    "- Another way of getting around (`?go=`) adds its entry when it is built. `?year=` opens the time-lapse on that year; leaving the controls drops it.",
    "",
  ].join("\n");
}

/** A year worth opening: a whole number in a sane range, else nothing. */
const readYear = (raw: string | null): number | null => {
  const n = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(n) && n >= 1600 && n <= 2200 ? n : null;
};

export interface Address {
  town: string | undefined;
  area: string | undefined;
  /** The raw `camera` text, for `scenes` and for a start camera. */
  camera: string | null;
  exact: boolean;
  view: "street" | "map";
  thing: string | null;
  panel: "sources" | null;
  /** The mode feature the page opens in (`?go=<feature id>`), when the address names one. */
  go: string | null;
  time: string | null;
  /** The calendar year the time-lapse opens on, or null. */
  year: number | null;
  light: "light" | "dark";
  /** Test switches, read by name. */
  switches: { get(key: string): string | null };
}

/** What the address says. The only reader of `location.search` and `location.pathname`. */
export function readAddress(search = location.search, pathname = location.pathname): Address {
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
    go: /^[a-z][a-z0-9_-]{0,31}$/.test(p.get("go") ?? "") ? p.get("go") : null,
    time: p.get("time"),
    year: readYear(p.get("year")),
    light: p.get("light") === "dark" ? "dark" : "light",
    switches: { get: (key) => p.get(key) },
  };
}

export interface Where {
  view: "street" | "map";
  thing?: string | null;
  panel?: "sources" | null;
  camera?: CameraSpec | null;
  year?: number | null;
  /** The mode feature the visitor is in, when it is not walking; left out, the address has no `go`. */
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
  if (where.go) out.set("go", where.go);
  const q = out.toString();
  return `${pathname}${q ? `?${q}` : ""}`;
}
