// The site shell. `/` lists towns with a listed area; `/<town>` and `/<town>/<area>` open the walk.
// Feature folders are found by a build-time glob, so a new feature needs no edit here.
import { CameraSpec, type ViewPick, type ViewReport, type ViewTap } from "@opentown/contracts";
import {
  type BudgetRow,
  budgetRows,
  cameraSpecOf,
  createViewer,
  type FeatureDefinition,
  FirstViewFailed,
  fitMapSize,
  type Inspection,
  loadHouse,
  MAP_NORMAL,
  type MapSettings,
  type ModeInfo,
  mountTimelinePanel,
  PageOutOfDate,
  perfText,
  type ViewerStats,
} from "@opentown/engine";
import { loadMapSettings, saveMapSettings } from "./map-settings";
import { createModeSwitcher } from "./mode-switcher";
import { forgetSavedPlacesInAddress, readAddress, savedPlacesLink, type Where, writeAddress } from "./places";
import { decodeList, loadList, openingPlace, type Store } from "./saved-places";
import { mountSavedPlaces } from "./saved-places-panel";
import { openScene } from "./scenes";
import { createUsage, usageMarked } from "./usage";

// The town's data: beside the page, or at the address the page was built with (always read as a folder).
const DATA = (() => {
  const base = (import.meta.env.VITE_DATA_BASE as string | undefined) ?? `${location.origin}/data/`;
  return base.endsWith("/") ? base : `${base}/`;
})();
const found = import.meta.glob<{ default: FeatureDefinition }>("../../features/*/src/feature.ts");
const features: Record<string, () => Promise<FeatureDefinition>> = {};
for (const [path, load] of Object.entries(found)) {
  const id = path.split("/").at(-3)!;
  features[id] = async () => (await load()).default;
}

// What each mode says about itself (name, icon, where it can be used) is a file of its own that loads with the page; the
// mode's code stays behind the lazy glob above until someone picks it.
const modeInfos: Record<string, ModeInfo> = {};
for (const [path, m] of Object.entries(
  import.meta.glob<{ default: ModeInfo }>("../../features/*/src/mode.ts", { eager: true }),
))
  modeInfos[path.split("/").at(-3)!] = m.default;

// Browser tests build the page with two invented modes (tests/fixtures/modes); a published page has none, and the
// bundler drops this branch when the build is not told (`VITE_TEST_MODES`).
async function addTestModes() {
  if (import.meta.env.VITE_TEST_MODES !== "1") return;
  for (const [path, load] of Object.entries(
    import.meta.glob<{ default: FeatureDefinition }>("../../tests/fixtures/modes/*/feature.ts"),
  ))
    features[path.split("/").at(-2)!] = async () => (await load()).default;
  for (const [path, load] of Object.entries(
    import.meta.glob<{ default: ModeInfo }>("../../tests/fixtures/modes/*/mode.ts"),
  ))
    modeInfos[path.split("/").at(-2)!] = (await load()).default;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
// The address is read in one place (./places); `params` reads the test switches.
const address = readAddress();
const params = address.switches;
const { town: townSlug, area: areaSlug } = address;
/** How long the walker stands still before the address follows. */
const STILL_MS = 1000;
/** How long the year must stand still before the address is rewritten to it. */
const YEAR_WRITE_MS = 300;
/** How long a streamed town is given to bring in the squares round a linked thing. */
const STREAM_WAIT_MS = 60000;
/** How often a linked building is looked for while the squares round it come in. */
const LINK_POLL_MS = 100;
/** What the loading picture says once the first houses have taken over 10 seconds. */
const SLOW_TEXT = "The connection is slow. Still loading the town";
/** A failure is on the screen: nothing takes it away. */
let pageFailed = false;
const MISSING_THING = "This place isn't available right now.";

declare global {
  interface Window {
    __opentown?: {
      ready: boolean;
      error?: string;
      stats?: unknown;
      /** Where the viewer stands and what is on screen, as JSON (docs/view-report.md). */
      report?: () => ViewReport;
      pick?: (x: number, y: number) => ViewPick;
      onPick?: (listener: (t: ViewTap) => void) => () => void;
      snapshot?: () => Promise<Blob>;
      highlight?: (id: string | null) => boolean;
      /** Far detail jobs still to build; zero once everything is. */
      detailLeft?: () => number;
      /** Calls to the renderer so far, for a test that counts draws between animation frames. */
      drawPasses?: () => number;
      /** What panels (the round map) took in frame updates, milliseconds, and the frames they ran in. */
      panelTime?: () => { ms: number; frames: number };
      /** The far detail's slices: how many, the longest and how many passed their budget (ms). */
      sliceLog?: () => { count: number; maxMs: number; overBudget: number; budgetMs: number };
    };
    __opentownWhere?: () => [number, number];
    __opentownCameraY?: () => number;
    __opentownAim?: () => [number, number, number];
    __opentownInside?: (e: number, n: number) => boolean;
    __opentownLook?: (u: number, pitchDeg: number) => void | Promise<void>;
    __opentownSettle?: () => void;
    __opentownShowcase?: () => number[];
  }
}

/** The browser's storage, or null where the browser blocks it (reading the name can throw). */
function browserStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** What to tell the person when their settings could not be kept on this device; null when they were. */
function keptMapSettings(failed: null | "blocked" | "full"): string | null {
  if (!failed) return null;
  return failed === "full"
    ? "This device has no room left to keep your settings, so they will be lost when the page closes."
    : "This browser is not letting the page keep your settings, so they will be lost when the page closes.";
}

/** `?firstframems=`: a number of ms of at least 0; empty, blank or non-numeric is ignored. */
function firstFrameMs(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** A share link's camera, or null when it is missing or malformed (the area's start camera is used). */
function parseCamera(text: string | null): CameraSpec | null {
  if (!text) return null;
  try {
    const r = CameraSpec.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Says a town or area is not here, with the way to the list of towns; nothing else of the page shows. */
function showMissing(what: "town" | "area") {
  $("town").hidden = true;
  $("missing-text").textContent = what === "town" ? "This town isn't here." : "This area isn't here.";
  $("missing").hidden = false;
  $("cover").hidden = true;
  document.title = "Open Town";
  window.__opentown = { ready: true, error: undefined };
}

function showInspection(i: Inspection | null) {
  const sheet = $("inspect");
  if (!i) {
    sheet.hidden = true;
    return;
  }
  // A tapped part leads (its name, then how it is known); the house follows under its own address.
  const part = $("inspect-part");
  const house = $("inspect-house");
  $("inspect-title").textContent = i.part ? i.part.title : i.title;
  part.hidden = !i.part;
  part.textContent = i.part?.how ?? "";
  part.classList.toggle("est", !!i.part?.estimated);
  house.hidden = !i.part;
  house.textContent = i.part ? i.title : "";
  // A building with several homes lists them, the tapped side first.
  $("inspect-homes").replaceChildren(
    ...i.homes.map((h) => {
      const li = document.createElement("li");
      if (h.tapped) li.className = "here";
      const name = document.createElement("strong");
      name.textContent = h.title;
      li.append(name);
      if (h.tapped) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "this side";
        li.append(tag);
      }
      if (h.detail) {
        const d = document.createElement("span");
        d.className = "detail";
        d.textContent = h.detail;
        li.append(d);
      }
      return li;
    }),
  );
  const notes = $("inspect-notes");
  notes.replaceChildren(
    ...i.notes.map((n) => {
      const li = document.createElement("li");
      li.textContent = n;
      if (n.startsWith("The town's outline may show")) li.className = "warn";
      return li;
    }),
  );
  const dl = $("inspect-rows");
  dl.replaceChildren();
  let lastHow = "";
  for (const r of i.rows) {
    const dt = document.createElement("dt");
    dt.textContent = r.label;
    const dd = document.createElement("dd");
    if (r.estimated) dd.className = "est";
    if (/^#[0-9A-F]{6}$/.test(r.value)) {
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = r.value;
      dd.append(sw);
    }
    dd.append(r.value);
    // Say how a value is known once, where it changes, not on every row.
    if (r.provenance !== lastHow) {
      const how = document.createElement("span");
      how.className = "how";
      how.textContent = r.provenance;
      dd.append(how);
      lastHow = r.provenance;
    }
    dl.append(dt, dd);
  }
  sheet.hidden = false;
  sheet.scrollTop = 0;
  $("hint").hidden = true;
}

/** Compressed KB moved for the resources under `prefix` (of one kind), or undefined where the browser does not say. */
function transferKb(prefix: string, kind?: string): number | undefined {
  const list = performance
    .getEntriesByType("resource")
    .filter((e): e is PerformanceResourceTiming => e.name.startsWith(prefix))
    .filter((e) => !kind || e.initiatorType === kind);
  // A cross-origin resource reports 0 unless it allows timing: that is "not known", not "free".
  if (!list.length || list.every((e) => e.transferSize === 0)) return undefined;
  return list.reduce((n, e) => n + e.transferSize, 0) / 1024;
}

/**
 * The two invented houses, each twice, in a row on open ground west of the street: near then far of the
 * first house, near then far of the second. Their fronts face west, towards a walker coming from there.
 */
async function showcaseHouses() {
  const base = `${location.origin}/showcase`;
  const res = await fetch(`${base}/index.json`);
  if (!res.ok) throw new Error(`showcase index: HTTP ${res.status}`);
  const { houses } = (await res.json()) as { houses: string[] };
  const row: NonNullable<Parameters<typeof createViewer>[0]["showcase"]> = [];
  let slot = 0;
  for (const name of houses)
    for (const tier of [0, 2]) {
      row.push({ house: await loadHouse(base, name), e: -190, n: 75 - 30 * slot, yaw_deg: -90, tier });
      slot++;
    }
  return row;
}

async function openTown(slug: string) {
  // A town with no published pointer is said to be missing at once, not after the loader's retries.
  // Only a 404, or the HTML page a local server answers with, says so; a brief server error goes on to the loader's retries.
  const missing = await fetch(new URL(`${slug}/live.json`, DATA))
    .then(async (r) => {
      if (r.status === 404) return true;
      if (!r.ok) return false;
      return r.json().then(
        () => false,
        () => true,
      );
    })
    .catch(() => false);
  if (missing) return showMissing("town");
  $("town").hidden = false;
  const det = params.get("render") === "1";
  const usage = createUsage({ target: window, nowMs: () => performance.now(), silent: det });
  const camera = address.camera;
  // The town opens on the saved place marked "Open here", unless the link has its own camera, house, area or map view.
  const opening =
    det || areaSlug || address.camera || address.thing || address.view === "map"
      ? null
      : openingPlace(loadList(browserStore(), slug).list);
  const hint = $("hint");
  const perfOn = params.get("perf") === "1";
  const perf = $("perf");
  $("perf-box").hidden = !perfOn;
  // The device's name and pixel ratio travel with the numbers, so a pasted table says what it was measured on.
  const device = () => ({
    name: /\(([^)]*)\)/.exec(navigator.userAgent)?.[1] ?? navigator.platform,
    pixelRatio: devicePixelRatio,
  });
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  $("perf-copy").addEventListener("click", async (ev) => {
    const b = ev.currentTarget as HTMLButtonElement;
    clearTimeout(copiedTimer);
    try {
      await navigator.clipboard.writeText(perfText(rows, device()));
      b.textContent = "Copied";
    } catch {
      b.textContent = "Could not copy";
    }
    copiedTimer = setTimeout(() => {
      b.textContent = "Copy numbers";
    }, 2000);
  });
  // The table is for a 390 px phone; a long task is any main-thread task over 50 ms after the first frame.
  const phone = innerWidth <= 480;
  let longTasks: number | undefined;
  let rows: BudgetRow[] = [];
  const enrich = (s: ViewerStats) => {
    const p = s.perf;
    rows = budgetRows(
      {
        transferKb: transferKb(DATA),
        shellKb: transferKb(location.origin, "script"),
        drawCalls: s.drawCalls,
        triangles: s.triangles,
        firstFrameS: s.buildMs / 1000,
        longTasksOver50: longTasks,
        shadowTriangles: p?.shadowTriangles ?? undefined,
        compileMs: p?.compileMs ?? undefined,
        fpsMiddle: p?.fpsMiddle ?? undefined,
        fpsSlow: p?.fpsSlow ?? undefined,
        longestFrameMs: p?.longestFrameMs ?? undefined,
        longestFrameParts: p?.longestFrameParts ?? undefined,
        geometryMb: p?.geometryMb ?? undefined,
        textureMb: p?.textureMb ?? undefined,
        textureNote: p?.textureNote ?? undefined,
        homeTriangles: p?.homeTriangles ?? undefined,
      },
      phone,
    );
    if (perfOn) perf.textContent = perfText(rows, device(), params.get("perfstable") === "1");
    return { ...s, budget: rows };
  };
  // The address follows the card, the panel and the view. Opening one adds a step to the back button (marked in
  // the step's state, so closing it goes back rather than adding another); walking only replaces the step.
  let viewerNow: Awaited<ReturnType<typeof createViewer>> | null = null;
  let shownThing: string | null = null;
  let shownTitle = "";
  let fixAddressAfterBack = false;
  // Picking a saved place is a jump; each step remembers how many jumps came before it, so Back and Forward
  // know when the walker must be carried too (a short walk and a closed card do not).
  const jumpOf = (st: unknown) => (st as { jump?: number } | null)?.jump ?? 0;
  let jump = jumpOf(history.state);
  // The way of getting around now, for the address ("walk" writes nothing).
  let modeNow = "walk";
  let rebaseWalkLater = () => {};
  const nowView = () => viewerNow?.view ?? address.view;
  const addressNow = () => readAddress();
  const writeStep = (
    mode: "push" | "replace",
    state: { card?: true; panel?: true } | null,
    over: Partial<Where> = {},
    jumpTo = jump,
  ) => {
    const a = addressNow();
    const url = writeAddress({
      view: nowView(),
      thing: shownThing,
      panel: a.panel,
      camera: a.camera ? parseCamera(a.camera) : null,
      year: a.year,
      go: modeNow,
      ...over,
    });
    if (mode === "push") history.pushState({ ...state, jump: jumpTo }, "", url);
    else history.replaceState({ ...(state ?? history.state), jump: jumpTo }, "", url);
  };
  const closeCard = () => {
    const wasShown = shownThing;
    shownThing = null;
    showInspection(null);
    // Only a card the address still names is the address's to close (back has already done it otherwise).
    if (!wasShown || addressNow().thing !== wasShown) return;
    if ((history.state as { card?: boolean } | null)?.card) {
      // Back returns to the step before the card, with its old camera: popstate writes where the walker stands.
      fixAddressAfterBack = true;
      history.back();
    } else writeStep("replace", null);
  };
  const cardShown = (i: Inspection | null) => {
    if (!i) return closeCard();
    showInspection(i);
    shownTitle = i.title;
    const already = shownThing;
    if (already !== i.entityId) usage.buildingOpened();
    shownThing = i.entityId;
    if (addressNow().thing === i.entityId) return;
    // A second house tapped while a card is open takes the card's step; a first one adds a step.
    if (already && (history.state as { card?: boolean } | null)?.card) writeStep("replace", { card: true });
    else writeStep("push", { card: true });
  };
  $("inspect")
    .querySelector(".close")!
    .addEventListener("click", () => closeCard());
  const showcase = params.get("showcase") === "1" ? await showcaseHouses() : undefined;
  // The round map shows while walking (not in a boat), when the town enables it and the page is not a picture.
  let walking = true;
  let roundOn = false;
  // The disc shows, and the switch it replaces goes, only once the map is drawing: until then (or if its code cannot
  // load) the page keeps the switch, so there is always a way up.
  let roundReady = false;
  // What the settings menu asks of the round map; kept on this device, and read by the map every frame.
  let mapSettings = loadMapSettings(browserStore());
  // The settings as the page applies them: the asked size held to what the screen has room for, so the map and the
  // stick never meet. The map reads this, so its canvas stays as sharp as the size it shows.
  let applied: MapSettings = mapSettings;
  const syncRound = () => {
    const round = $("round-map");
    // Beside an open card on a wide screen the map stands left of the card (the stylesheet's `--round-right`).
    const beside = innerWidth >= 720 && !$("inspect").hidden ? 14 + 380 + 14 : 22;
    applied = { ...mapSettings, sizePx: fitMapSize(mapSettings.sizePx, $("town").clientWidth, beside) };
    // The stick and the map share one width, so a change to it reaches both.
    $("town").style.setProperty("--round-size", `${applied.sizePx}px`);
    // A counted run repeats exactly (the disc is drawn only once the walker has moved enough to see it, so it would not).
    // With the map hidden in the menu, the switch stands in its place.
    const show =
      !det && params.get("perfstable") !== "1" && roundOn && roundReady && walking && mapSettings.shown;
    round.hidden = !show;
    $("town").classList.toggle("has-round", show);
  };
  const switcher = createModeSwitcher({
    root: $("mode-switch"),
    open: $<HTMLButtonElement>("mode-open"),
    menu: $("mode-menu"),
    onPick: (id) => void viewer.pickMode(id).catch(console.error),
  });
  await addTestModes();
  const viewer = await createViewer({
    lighting: address.light,
    showcase,
    canvas: $("scene") as HTMLCanvasElement,
    // `noworker=1` builds the far detail on the page's own thread, as a browser without workers does.
    worker: params.get("noworker") !== "1",
    // For browser tests: how long far detail may build before the first frame (0 builds one job; a large number builds it all).
    firstFrameMs: firstFrameMs(params.get("firstframems")),
    perf: perfOn,
    // `phone=1` pins the phone's quality (half-size wall pictures, smaller sky) for pictures that must repeat anywhere.
    stable: (perfOn && params.get("perfstable") === "1") || params.get("phone") === "1",
    dataBase: DATA,
    town: slug,
    area: areaSlug ?? null,
    onOutOfDate: (e) => {
      viewer.dispose();
      showFailure(e);
    },
    // `sky_color=ff00ff` draws a flat sky of that colour, so a browser test finds the ground's gaps.
    ...(/^[0-9a-f]{6}$/i.test(params.get("sky_color") ?? "")
      ? { skyColor: `#${params.get("sky_color")}` }
      : {}),
    streetReachM: params.get("stream_reach") ? Number(params.get("stream_reach")) : undefined,
    // After 10 seconds on the first houses the page says so; the loading picture stays until they are drawn.
    onSlow: () => {
      const cover = document.getElementById("cover-text");
      if (cover && !pageFailed) cover.textContent = SLOW_TEXT;
    },
    // A browser test sets how long the first houses may take before the page says so, in milliseconds.
    slowMs: params.get("slow_ms") ? Number(params.get("slow_ms")) : undefined,
    // A browser test sets the waits before a file that cannot be had is tried again, in milliseconds, comma between.
    retryWaitsMs: params.get("retry_waits_ms")
      ? params.get("retry_waits_ms")!.split(",").map(Number)
      : undefined,
    features,
    year: address.year,
    eraLevel: params.get("era_level") ? Number(params.get("era_level")) : undefined,
    stick: det ? null : $("stick"),
    round: det ? null : $<HTMLCanvasElement>("round-map"),
    mapSettings: () => applied,
    onRoundReady: () => {
      roundReady = true;
      syncRound();
    },
    // The round map opened or closed the overhead view: the page follows, as it does for its own switch.
    onView: (now) => {
      showView(now);
      writeStep("push", null, { view: now, thing: null });
    },
    pads: det ? null : $("pads"),
    // One button: a mode's own ("Leave boat"). The way into a mode is the switcher.
    onAction(action) {
      const b = $<HTMLButtonElement>("action");
      b.hidden = det || !action;
      b.textContent = action?.label ?? "";
      b.onclick = action ? () => action.run() : null;
    },
    modeInfos,
    onModes: (list) => switcher.show(list),
    go: det ? null : address.go,
    // The `go` the address named could not be followed: the address says walking, as the page is.
    onGoMissed: () => {
      if (!det && modeNow === "walk" && addressNow().go) writeStep("replace", null);
    },
    // The map switch suits walking only; a boat is left by the switcher or its own button.
    onMode: (id, base) => {
      const changed = id !== modeNow;
      modeNow = id;
      // The address follows the mode, so a reload or a shared link opens in it (`?go=`); walking writes none.
      if (changed && !det) writeStep("replace", null);
      $("view-switch").hidden = det || !base;
      walking = base;
      syncRound();
      // A mode starting or ending moves the camera: that is not a walk.
      if (changed) rebaseWalkLater();
    },
    start: det ? null : (opening?.camera ?? parseCamera(camera)),
    startExact: !det && (!!opening || address.exact),
    startView: opening?.view ?? address.view,
    // A link to a building with no camera: the town opens at the building, so its squares are the first asked for.
    thing: det || address.camera || opening ? null : address.thing,
    time: address.time,
    deterministic: det
      ? {
          time: address.time,
          camera: parseCamera(camera) ?? undefined,
        }
      : null,
    ui: {
      showInspection: cardShown,
      setHint(text) {
        hint.hidden = det || perfOn || !text;
        hint.textContent = text ?? "";
      },
    },
    onStats(s) {
      window.__opentown = {
        ...window.__opentown,
        ready: window.__opentown?.ready ?? false,
        stats: enrich(s),
      };
    },
  });
  // Available from the first frame, so a test can count draws while the far detail is still coming in.
  window.__opentown = {
    ...window.__opentown,
    ready: window.__opentown?.ready ?? false,
    drawPasses: () => viewer.drawPasses(),
    panelTime: () => viewer.panelTime(),
    sliceLog: () => viewer.sliceLog(),
  };
  try {
    // From here on: tasks after the first frame, not the page load. A browser without them leaves the row unmeasured.
    if (
      typeof PerformanceObserver === "undefined" ||
      !PerformanceObserver.supportedEntryTypes?.includes("longtask")
    )
      throw new Error("no long task entries");
    new PerformanceObserver((l) => {
      longTasks = (longTasks ?? 0) + l.getEntries().length;
    }).observe({ type: "longtask" });
    longTasks = 0;
  } catch {
    longTasks = undefined;
  }
  viewerNow = viewer;
  // The time-lapse controls: one button until opened. The address carries the year while they are open.
  if (!det)
    void viewer.timeLapseReady.then((lapse) => {
      if (!lapse) return;
      mountTimelinePanel(document.body, lapse);
      // The address follows the year once a drag settles: a browser limits how often it may be rewritten.
      let writeYearLater: ReturnType<typeof setTimeout> | undefined;
      lapse.listen(() => {
        clearTimeout(writeYearLater);
        writeYearLater = setTimeout(() => {
          const year = lapse.state.open && lapse.state.clock === "years" ? lapse.state.year : null;
          if (addressNow().year !== year) writeStep("replace", null, { year });
        }, YEAR_WRITE_MS);
      });
    });
  const { manifest, area } = viewer;
  if (areaSlug && !manifest.areas.some((a) => a.slug === areaSlug)) {
    viewer.dispose();
    return showMissing("area");
  }
  document.title = `${area.title}, ${manifest.town.name}`;
  $("town-name").textContent = manifest.town.name;
  $("area-title").textContent = area.title;
  if (det) for (const id of ["stick", "hint", "view-switch", "round-map", "mode-switch"]) $(id).hidden = true;
  roundOn = manifest.features.some((f) => f.id === "minimap") && "minimap" in features;
  syncRound();
  // A turned phone or an opened card changes the room the map has.
  addEventListener("resize", syncRound);
  new MutationObserver(syncRound).observe($("inspect"), { attributes: true, attributeFilter: ["hidden"] });
  // One tap switches between street level and the map; each keeps its place.
  const sw = $<HTMLButtonElement>("view-switch");
  const showView = (now: "street" | "map") => {
    sw.classList.toggle("map", now === "map");
    sw.setAttribute("aria-label", now === "map" ? "Switch to street level" : "Switch to map view");
    $("stick").hidden = now === "map";
    // Overhead, a touch on the round map goes through to the scene, which the map's own controls read.
    $("round-map").classList.toggle("over", now === "map");
  };
  if (viewer.view === "map") showView("map");
  // `?view=map` with no exact camera: the viewer starts at street level, so switch once it is up.
  else if (address.view === "map" && !det) {
    try {
      showView(await viewer.setView("map"));
    } catch (e) {
      console.error(e);
    }
  }
  sw.addEventListener("click", async () => {
    sw.disabled = true;
    const to = viewer.view === "street" ? "map" : "street";
    try {
      showView(await viewer.setView(to));
      // The step is added without the card (the map closes it), so closing it makes no step of its own.
      writeStep("push", null, { view: viewer.view, thing: null });
    } catch (e) {
      console.error(e);
    } finally {
      sw.disabled = false;
    }
  });
  if (det) document.querySelector<HTMLElement>(".bar")!.hidden = params.get("chrome") !== "1";
  const list = $("credits-list");
  list.replaceChildren(
    ...manifest.attribution.map((a) => {
      const li = document.createElement("li");
      li.textContent = `${a.title}: ${a.attribution}. ${a.redistribution === "unconfirmed" ? "Reuse terms not yet confirmed with the publisher." : a.license}`;
      return li;
    }),
  );
  void viewer.sky.then((sky) => {
    if (!sky) return;
    const li = document.createElement("li");
    li.textContent = sky.credit;
    list.append(li);
  });
  const dialog = $("credits") as HTMLDialogElement;
  // Every way the dialog opens (the button, a link, forward) reads the mark and tells the listener once.
  const openCredits = () => {
    $("usage-note").hidden = !usageMarked(document.documentElement);
    usage.creditsOpened();
    dialog.showModal();
  };
  $("credits-open").addEventListener("click", () => {
    openCredits();
    writeStep("push", { panel: true }, { panel: "sources" });
  });
  dialog.addEventListener("close", () => {
    // A close that was queued before forward opened the dialog again must not close it a second time.
    if (dialog.open) return;
    // A panel the address still names is the address's to close; after back it is already gone from it.
    if (addressNow().panel !== "sources") return;
    if ((history.state as { panel?: boolean } | null)?.panel) history.back();
    else writeStep("replace", null, { panel: null });
  });
  // A streamed town keeps its loading picture until the land and the rough houses and streets in view are drawn together.
  try {
    await viewer.firstView;
  } catch (e) {
    // The files for this spot cannot be read: say so and offer Try again, never open on bare grass.
    viewer.dispose();
    return showFailure(e);
  }
  // A failure shown while this waited (the page is out of date) stays on the screen.
  if (pageFailed) return;
  $("cover").hidden = true;
  // The town can be walked from here on.
  usage.townLoaded();
  // Only a change of place in street view is a walk: looking around, the map view and a placement by a link are not.
  const standKey = () => {
    const { e, n } = cameraSpecOf(viewer.ctx.camera).position;
    return `${viewer.view}:${e}:${n}`;
  };
  let stood = standKey();
  let stoodView = viewer.view;
  const rebaseWalk = () => {
    stood = standKey();
    stoodView = viewer.view;
  };
  rebaseWalkLater = rebaseWalk;
  // Walking writes no address; a second of standing still after it replaces the current step with where the walker is.
  if (!det) {
    let last = JSON.stringify(cameraSpecOf(viewer.ctx.camera));
    rebaseWalk();
    let pending: CameraSpec | null = null;
    let movedAt = 0;
    setInterval(() => {
      const spec = cameraSpecOf(viewer.ctx.camera);
      const text = JSON.stringify(spec);
      if (text !== last) {
        last = text;
        // A switch of view moves the camera too: it only takes a new baseline.
        if (viewer.view !== stoodView) rebaseWalk();
        else if (standKey() !== stood && viewer.view === "street") {
          if (modeNow === "walk") usage.firstWalk();
          rebaseWalk();
        }
        pending = spec;
        movedAt = performance.now();
      } else if (pending && performance.now() - movedAt >= STILL_MS) {
        writeStep("replace", null, { camera: pending });
        pending = null;
      }
    }, 250);
  }
  // A link to a card or panel opens it. A thing the page did not load gets one sentence, the same whether it never
  // existed or is held back. With a camera in the link the camera wins; without one the walker stands where it is seen.
  // A streamed town loads its squares after the first frame, so the thing is looked for until they are in, up to a limit.
  // Asking for another place cancels the wait for the one before.
  let thingAsk = 0;
  const openLinkedThing = async (id: string, stand: boolean) => {
    const mine = ++thingAsk;
    const until = performance.now() + STREAM_WAIT_MS;
    // A link that moves the walker does so only while the visitor has neither walked nor opened a card of their own
    // since the page opened: a building that comes in late never pulls them away from where they are.
    let placed = standKey();
    const mayMove = () => stand && standKey() === placed && (!shownThing || shownThing === id);
    // The walker goes in front of the house only when the squares round it are built: the street it faces and the
    // neighbours it must keep clear of may lie in a square that comes after the house's own. The card does not wait.
    const standWhenIn = async () => {
      const limit = performance.now() + STREAM_WAIT_MS;
      for (;;) {
        if (mine !== thingAsk || !mayMove()) return;
        const placedNow = viewer.standBefore(id, performance.now() >= limit);
        if (placedNow !== null) {
          if (placedNow) rebaseWalk();
          return;
        }
        await new Promise((r) => setTimeout(r, LINK_POLL_MS));
      }
    };
    let settled = false;
    // The next rest, not the first: a far square is asked for when the walker jumps, and only then is it in.
    void viewer.nextRest().then(() => {
      settled = true;
    });
    // The card opens the moment the building itself is in, not when the whole town is at rest.
    for (;;) {
      if (mine !== thingAsk) return;
      if (stand && shownThing && shownThing !== id) return;
      if (viewer.openThing(id, false)) {
        rebaseWalk();
        return void (await standWhenIn());
      }
      if (settled || performance.now() >= until) break;
      await new Promise((r) => setTimeout(r, LINK_POLL_MS));
    }
    if (mine !== thingAsk) return;
    if (viewer.openThing(id, false)) {
      rebaseWalk();
      return void (await standWhenIn());
    }
    // A link whose building spot could not be read before the first view: the release says where it stands, the walker
    // goes there, and the card opens once the square is in. Only a link with no camera moves the walker (the camera wins).
    const spot = mayMove() ? await viewer.whereIs(id).catch(() => null) : null;
    if (mine !== thingAsk) return;
    if (spot && mayMove() && viewer.standAt(spot[0], spot[1])) {
      rebaseWalk();
      placed = standKey();
      const limit = performance.now() + STREAM_WAIT_MS;
      while (performance.now() < limit) {
        if (mine !== thingAsk) return;
        if (viewer.openThing(id, false)) {
          rebaseWalk();
          return void (await standWhenIn());
        }
        await new Promise((r) => setTimeout(r, LINK_POLL_MS));
      }
    }
    if (mine !== thingAsk) return;
    shownThing = null;
    hint.hidden = false;
    hint.textContent = MISSING_THING;
  };
  if (address.thing && !det) void openLinkedThing(address.thing, !address.camera);
  else if (opening?.thing) void openLinkedThing(opening.thing, false);
  // The address names the place the town opened on, so the first step back stays where it is.
  if (opening) writeStep("replace", null, { view: viewer.view, camera: opening.camera });
  // A proof render and a counted run wait for the town past the area, so what they show or count is the same each time; a visitor's page does not.
  // Ready means everything is built: the far detail comes after the first frame.
  await viewer.detailReady;
  if (det || params.get("perfstable") === "1") {
    await viewer.backdrop;
    // The town past the area is in the scene but not yet in a drawn frame: count it too.
    if (!det) viewer.render();
  }
  // A streamed town is shown when everything it was asked for is in.
  if (det) await viewer.atRest;
  if (det) {
    $("place-open").hidden = true;
    $("places-list").hidden = true;
  } else {
    const carried = address.savedPlaces ? decodeList(address.savedPlaces) : null;
    mountSavedPlaces({
      town: slug,
      store: browserStore(),
      button: $("place-open"),
      root: $("places-list"),
      here: {
        get house() {
          return shownThing ? { id: shownThing, title: shownTitle } : null;
        },
        standingSpot: (id) => viewer.standingSpot(id),
        camera: () => cameraSpecOf(viewer.ctx.camera),
        roadName: () => {
          const { x, z } = viewer.ctx.camera.position;
          return viewer.ctx.query.nearestRoadPoint(x, -z)?.name || null;
        },
        view: () => viewer.view,
      },
      async goTo(place) {
        // Another pick, or this one, ends any wait for a house a moment ago.
        thingAsk++;
        // Where the walker stands now goes into the step they leave, so Back can bring them here.
        writeStep("replace", null, { camera: cameraSpecOf(viewer.ctx.camera) });
        // An open card is left by the pick itself: without this, leaving for the overhead view would close it with a
        // Back of its own, on top of the step pushed below.
        const cardBefore = shownThing;
        shownThing = null;
        const now = await viewer.goTo(place.camera, place.view);
        if (!now) {
          shownThing = cardBefore;
          hint.hidden = false;
          hint.textContent = "This place cannot be opened right now.";
          return;
        }
        showView(now);
        // The step is added without a card; a house's own card adds its step when it opens.
        shownThing = null;
        showInspection(null);
        jump += 1;
        writeStep(
          "push",
          null,
          { view: now, thing: null, camera: now === place.view ? place.camera : null },
          jump,
        );
        if (place.thing && now === "street") await openLinkedThing(place.thing, false);
      },
      settings: {
        get: () => mapSettings,
        set(next) {
          mapSettings = next;
          syncRound();
          viewer.ctx.invalidate();
          return keptMapSettings(saveMapSettings(browserStore(), mapSettings));
        },
        reset() {
          mapSettings = { ...MAP_NORMAL };
          syncRound();
          viewer.ctx.invalidate();
          return keptMapSettings(saveMapSettings(browserStore(), mapSettings));
        },
      },
      linkFor: (encoded) => savedPlacesLink(encoded),
      carried: address.savedPlaces ? { list: carried, unreadable: !carried } : null,
      onCarriedOffered: forgetSavedPlacesInAddress,
    });
  }
  if (address.panel && !det && !dialog.open) openCredits();
  // Back and forward: the page follows the address.
  window.addEventListener("popstate", async () => {
    if (fixAddressAfterBack) {
      fixAddressAfterBack = false;
      shownThing = null;
      showInspection(null);
      writeStep(
        "replace",
        null,
        { thing: null, camera: cameraSpecOf(viewer.ctx.camera) },
        jumpOf(history.state),
      );
    }
    const a = addressNow();
    viewer.timeLapse?.applyYear(a.year);
    const stepJump = jumpOf(history.state);
    const target = a.camera ? parseCamera(a.camera) : null;
    const jumped = stepJump !== jump;
    jump = stepJump;
    if (jumped && target) {
      // A different jump: carry the walker to where this step was, before its card opens.
      thingAsk++;
      const now = await viewer.goTo(target, a.view);
      if (now) showView(now);
      else writeStep("replace", null, { view: viewer.view });
    } else if (a.view !== viewer.view) {
      const now = await viewer.setView(a.view);
      // The switch is refused while a boat is out: keep the page as it is and put the address back.
      if (now === viewer.view && now !== a.view) writeStep("replace", null, { view: now });
      else showView(now);
    }
    if (a.panel && !dialog.open) openCredits();
    if (!a.panel && dialog.open) dialog.close();
    if (a.thing) {
      if (shownThing !== a.thing) openLinkedThing(a.thing, false);
    } else if (shownThing) {
      shownThing = null;
      showInspection(null);
    }
  });
  window.__opentown = {
    ...window.__opentown,
    // Ready says the town has everything it was asked for: a streamed town's squares come in after the first picture.
    ready: window.__opentown?.ready ?? false,
    stats: enrich(viewer.stats),
    // For tools laid over the page: nothing runs until one of these is called.
    report: () => viewer.report(),
    pick: (x, y) => viewer.pick(x, y),
    onPick: (listener) => viewer.onPick(listener),
    snapshot: () => viewer.snapshot(),
    highlight: (id) => viewer.highlight(id),
    detailLeft: () => viewer.detailLeft(),
  };
  void viewer.atRest.then(() => {
    if (!pageFailed) window.__opentown = { ...window.__opentown!, ready: true };
  });
  // For browser tests: where the walker stands, in local metres.
  window.__opentownWhere = () => [viewer.ctx.camera.position.x, -viewer.ctx.camera.position.z];
  // Lifts the camera to a height above the ground and tilts it (down is negative), then draws.
  window.__opentownLook = (u, pitchDeg) => {
    const { x, z } = viewer.ctx.camera.position;
    viewer.ctx.camera.position.y = viewer.ctx.query.groundHeight(x, -z) + u;
    viewer.ctx.camera.rotation.x = (pitchDeg * Math.PI) / 180;
    return viewer.render();
  };
  // Back to the pose the page opened in, drawn once with the table published, so a picture repeats after a walk.
  const startPos = viewer.ctx.camera.position.clone();
  const startQuat = viewer.ctx.camera.quaternion.clone();
  window.__opentownSettle = () => viewer.settle(startPos, startQuat);
  window.__opentownCameraY = () => viewer.ctx.camera.position.y;
  window.__opentownAim = () => {
    viewer.ctx.camera.updateMatrixWorld(true);
    const m = viewer.ctx.camera.matrixWorld.elements;
    return [-m[8]!, -m[9]!, -m[10]!];
  };
  window.__opentownInside = (e, n) => viewer.ctx.query.inside(e, n);
  // The version each compiled house is drawn in, in the order they stand.
  window.__opentownShowcase = () => (showcase ?? []).map((s) => s.house.tier);
}

async function openIndex() {
  $("index").hidden = false;
  const res = await fetch(new URL("towns.json", DATA));
  const towns = res.ok ? ((await res.json()) as { slug: string; name: string; region: string }[]) : [];
  $("towns").replaceChildren(
    ...towns.map((t) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = `/${t.slug}`;
      a.textContent = `${t.name}, ${t.region}`;
      li.append(a);
      return li;
    }),
  );
  $("cover").hidden = true;
  window.__opentown = { ready: true };
}

(townSlug === "scenes"
  ? openScene(areaSlug ?? "", params.get("camera"))
  : townSlug
    ? openTown(townSlug)
    : openIndex()
).catch(showFailure);

function showFailure(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  pageFailed = true;
  window.__opentown = { ready: false, error: msg };
  $("cover").hidden = false;
  const cover = document.getElementById("cover-text");
  if (cover) cover.textContent = e instanceof FirstViewFailed ? msg : `This town could not be loaded. ${msg}`;
  if (cover && e instanceof FirstViewFailed) {
    const again = document.createElement("button");
    again.textContent = "Try again";
    again.addEventListener("click", () => location.reload());
    cover.append(" ", again);
  }
  // A page too old for the data asks for a reload; it never falls back to an older release by itself.
  if (cover && e instanceof PageOutOfDate) {
    const reload = document.createElement("button");
    reload.textContent = "Reload";
    reload.addEventListener("click", () => location.reload());
    cover.append(" ", reload);
  }
  console.error(e);
}
