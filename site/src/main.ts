// The site shell. `/` lists towns with a listed area; `/<town>` and `/<town>/<area>` open the walk.
// Feature folders are found by a build-time glob, so a new feature needs no edit here.
import { CameraSpec } from "@opentown/contracts";
import { budgetRows, createViewer, type FeatureDefinition, type Inspection } from "@opentown/engine";
import { openScene } from "./scenes";

const DATA = (import.meta.env.VITE_DATA_BASE as string | undefined) ?? `${location.origin}/data/`;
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
    __opentown?: { ready: boolean; error?: string; stats?: unknown };
    __opentownWhere?: () => [number, number];
    __opentownInside?: (e: number, n: number) => boolean;
  }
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

async function openTown(slug: string) {
  $("town").hidden = false;
  const det = params.get("render") === "1";
  const camera = params.get("camera");
  const hint = $("hint");
  const perf = $("perf");
  perf.hidden = params.get("perf") !== "1";
  // The table is for a 390 px phone; a long task is any main-thread task over 50 ms.
  const phone = innerWidth <= 480;
  let longTasks = 0;
  try {
    new PerformanceObserver((l) => {
      longTasks += l.getEntries().length;
    }).observe({ type: "longtask", buffered: true });
  } catch {
    // The browser has no long-task entries; the row stays unmeasured.
  }
  $("inspect")
    .querySelector(".close")!
    .addEventListener("click", () => showInspection(null));
  const viewer = await createViewer({
    canvas: $("scene") as HTMLCanvasElement,
    dataBase: DATA,
    town: slug,
    area: areaSlug ?? null,
    features,
    stick: det ? null : $("stick"),
    start: det ? null : parseCamera(camera),
    deterministic: det
      ? {
          time: params.get("time") ?? "2026-06-21T16:00:00Z",
          camera: parseCamera(camera) ?? undefined,
        }
      : null,
    ui: {
      showInspection,
      setHint(text) {
        hint.hidden = det || !text;
        hint.textContent = text ?? "";
      },
    },
    onStats(s) {
      const rows = budgetRows(
        {
          transferKb: s.bytes / 1024,
          drawCalls: s.drawCalls,
          triangles: s.triangles,
          firstFrameS: s.buildMs / 1000,
          longTasksOver50: longTasks,
          fps: s.fps || undefined,
        },
        phone,
      );
      if (!perf.hidden)
        perf.textContent = rows
          .map(
            (r) =>
              `${r.row}: ${r.value === null ? "not measured" : r.value.toFixed(r.value < 10 ? 1 : 0)} of ${r.limit}`,
          )
          .join("\n");
      window.__opentown = { ready: true, stats: { ...s, budget: rows } };
    },
  });
  const { manifest, area } = viewer;
  document.title = `${area.title}, ${manifest.town.name}`;
  $("town-name").textContent = manifest.town.name;
  $("area-title").textContent = area.title;
  if (det) for (const id of ["stick", "hint"]) $(id).hidden = true;
  if (det) document.querySelector<HTMLElement>(".bar")!.hidden = params.get("chrome") !== "1";
  const list = $("credits-list");
  list.replaceChildren(
    ...manifest.attribution.map((a) => {
      const li = document.createElement("li");
      li.textContent = `${a.title}: ${a.attribution}. ${a.redistribution === "unconfirmed" ? "Reuse terms not yet confirmed with the publisher." : a.license}`;
      return li;
    }),
  );
  const dialog = $("credits") as HTMLDialogElement;
  $("credits-open").addEventListener("click", () => dialog.showModal());
  $("cover").hidden = true;
  window.__opentown = { ready: true, stats: viewer.stats };
  // For browser tests: where the walker stands, in local metres.
  window.__opentownWhere = () => [viewer.ctx.camera.position.x, -viewer.ctx.camera.position.z];
  window.__opentownInside = (e, n) => viewer.ctx.query.inside(e, n);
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
).catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  window.__opentown = { ready: false, error: msg };
  const cover = document.getElementById("cover-text");
  if (cover) cover.textContent = `This town could not be loaded. ${msg}`;
  console.error(e);
});
