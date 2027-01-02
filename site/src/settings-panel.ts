// The settings menu as the page draws it: opened from the last row of the saved places list, in the same panel, with a
// way back. One row per setting, from the table below, so a feature that needs a setting adds a row here and the menu
// is otherwise unchanged. A change reaches the page and is kept on the device as it is made.
import {
  MAP_RADIUS_MAX_M,
  MAP_RADIUS_MIN_M,
  MAP_SIZE_MAX_PX,
  MAP_SIZE_MIN_PX,
  type MapSettings,
} from "@opentown/engine";

export type Row =
  | {
      key: keyof MapSettings;
      label: string;
      kind: "range";
      min: number;
      max: number;
      step: number;
      unit: string;
    }
  | { key: keyof MapSettings; label: string; kind: "toggle" };

/** The menu's rows, top to bottom. */
export const ROWS: Row[] = [
  {
    key: "radiusM",
    label: "Map shows",
    kind: "range",
    min: MAP_RADIUS_MIN_M,
    max: MAP_RADIUS_MAX_M,
    step: 10,
    unit: "m",
  },
  {
    key: "sizePx",
    label: "Map size",
    kind: "range",
    min: MAP_SIZE_MIN_PX,
    max: MAP_SIZE_MAX_PX,
    step: 10,
    unit: "px",
  },
  { key: "shown", label: "Show the map", kind: "toggle" },
  { key: "turns", label: "Map turns with you", kind: "toggle" },
];

export interface SettingsDeps {
  get(): MapSettings;
  /** Takes a new set: the page shows it at once and keeps it. Returns why it could not be kept, or null. */
  set(next: MapSettings): string | null;
  /** Puts every setting back to its normal value; returns why it could not be kept, or null. */
  reset(): string | null;
  back(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Draws the menu into `root`, in place of whatever is there. */
export function drawSettings(root: HTMLElement, d: SettingsDeps, problem: string | null = null): void {
  const note = el("p", "note problem");
  note.setAttribute("role", "status");
  const say = (message: string | null) => {
    note.textContent = message ?? "";
    note.hidden = !message;
  };
  say(problem);
  const head = el("div", "settings-head");
  const back = el("button", "back", "Back");
  back.type = "button";
  back.addEventListener("click", d.back);
  head.append(back, el("strong", undefined, "Settings"));
  const kids: HTMLElement[] = [head, note];
  const current = d.get();
  for (const row of ROWS) {
    const id = `setting-${row.key}`;
    const wrap = el("div", "setting");
    const label = el("label", undefined, row.label);
    label.htmlFor = id;
    const input = el("input");
    input.id = id;
    if (row.kind === "range") {
      input.type = "range";
      input.min = String(row.min);
      input.max = String(row.max);
      input.step = String(row.step);
      input.value = String(current[row.key]);
      const value = el("span", "value", `${input.value} ${row.unit}`);
      input.addEventListener("input", () => {
        value.textContent = `${input.value} ${row.unit}`;
        say(d.set({ ...d.get(), [row.key]: Number(input.value) }));
      });
      wrap.append(label, value, input);
    } else {
      input.type = "checkbox";
      input.checked = current[row.key] as boolean;
      input.addEventListener("change", () => say(d.set({ ...d.get(), [row.key]: input.checked })));
      wrap.classList.add("toggle");
      wrap.append(label, input);
    }
    kids.push(wrap);
  }
  const reset = el("button", "reset", "Reset to normal");
  reset.type = "button";
  reset.addEventListener("click", () => drawSettings(root, d, d.reset()));
  kids.push(reset);
  root.replaceChildren(...kids);
  back.focus();
}
