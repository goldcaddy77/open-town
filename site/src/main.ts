// The site shell. `/` lists towns with a listed area; `/<town>` and `/<town>/<area>` open the walk.
// Feature folders are found by a build-time glob, so a new feature needs no edit here.
import { CameraSpec, type ViewPick, type ViewReport, type ViewTap } from "@opentown/contracts";
import {
  type BudgetRow,
  budgetRows,
  createViewer,
  type FeatureDefinition,
  type Inspection,
  loadHouse,
  PageOutOfDate,
  perfText,
  type ViewerStats,
} from "@opentown/engine";
import { openScene } from "./scenes";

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

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const [townSlug, areaSlug] = location.pathname.split("/").filter(Boolean);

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
      /** The far detail's slices: how many, the longest and how many passed their budget (ms). */
      sliceLog?: () => { count: number; maxMs: number; overBudget: number; budgetMs: number };
    };
    __opentownWhere?: () => [number, number];
    __opentownCameraY?: () => number;
    __opentownAim?: () => [number, number, number];
    __opentownInside?: (e: number, n: number) => boolean;
    __opentownLook?: (u: number, pitchDeg: number) => void;
    __opentownSettle?: () => void;
    __opentownShowcase?: () => number[];
  }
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
  $("town").hidden = false;
  const det = params.get("render") === "1";
  const camera = params.get("camera");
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
  $("inspect")
    .querySelector(".close")!
    .addEventListener("click", () => showInspection(null));
  const showcase = params.get("showcase") === "1" ? await showcaseHouses() : undefined;
  const viewer = await createViewer({
    lighting: params.get("light") === "dark" ? "dark" : "light",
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
    // A browser test sets the size at which an area streams, so a small invented town can take that path.
    streamOver: params.get("stream_over") ? Number(params.get("stream_over")) : undefined,
    features,
    eraLevel: params.get("era_level") ? Number(params.get("era_level")) : undefined,
    stick: det ? null : $("stick"),
    start: det ? null : parseCamera(camera),
    startExact: !det && params.get("exact") === "1",
    startView: params.get("view") === "map" ? "map" : "street",
    time: params.get("time"),
    deterministic: det
      ? {
          time: params.get("time"),
          camera: parseCamera(camera) ?? undefined,
        }
      : null,
    ui: {
      showInspection,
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
  const { manifest, area } = viewer;
  document.title = `${area.title}, ${manifest.town.name}`;
  $("town-name").textContent = manifest.town.name;
  $("area-title").textContent = area.title;
  if (det) for (const id of ["stick", "hint", "view-switch"]) $(id).hidden = true;
  // One tap switches between street level and the map; each keeps its place.
  const sw = $<HTMLButtonElement>("view-switch");
  const showView = (now: "street" | "map") => {
    sw.classList.toggle("map", now === "map");
    sw.setAttribute("aria-label", now === "map" ? "Switch to street level" : "Switch to map view");
    $("stick").hidden = now === "map";
  };
  if (viewer.view === "map") showView("map");
  sw.addEventListener("click", async () => {
    sw.disabled = true;
    try {
      const now = await viewer.setView(viewer.view === "street" ? "map" : "street");
      showView(now);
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
  $("credits-open").addEventListener("click", () => dialog.showModal());
  $("cover").hidden = true;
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
  window.__opentown = {
    ...window.__opentown,
    ready: true,
    stats: enrich(viewer.stats),
    // For tools laid over the page: nothing runs until one of these is called.
    report: () => viewer.report(),
    pick: (x, y) => viewer.pick(x, y),
    onPick: (listener) => viewer.onPick(listener),
    snapshot: () => viewer.snapshot(),
    highlight: (id) => viewer.highlight(id),
    detailLeft: () => viewer.detailLeft(),
  };
  // For browser tests: where the walker stands, in local metres.
  window.__opentownWhere = () => [viewer.ctx.camera.position.x, -viewer.ctx.camera.position.z];
  // Lifts the camera to a height above the ground and tilts it (down is negative), then draws.
  window.__opentownLook = (u, pitchDeg) => {
    const { x, z } = viewer.ctx.camera.position;
    viewer.ctx.camera.position.y = viewer.ctx.query.groundHeight(x, -z) + u;
    viewer.ctx.camera.rotation.x = (pitchDeg * Math.PI) / 180;
    viewer.render();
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
  window.__opentown = { ready: false, error: msg };
  $("cover").hidden = false;
  const cover = document.getElementById("cover-text");
  if (cover) cover.textContent = `This town could not be loaded. ${msg}`;
  // A page too old for the data asks for a reload; it never falls back to an older release by itself.
  if (cover && e instanceof PageOutOfDate) {
    const reload = document.createElement("button");
    reload.textContent = "Reload";
    reload.addEventListener("click", () => location.reload());
    cover.append(" ", reload);
  }
  console.error(e);
}
