// The small switcher at the top right: one button showing the way of getting around you are in (a person, walking),
// and a row of the others beside it when it is tapped. It only draws the list the viewer gives it and reports a pick;
// which modes are listed is the engine's `listModes`. With fewer than two modes there is nothing to switch, so it hides.
import type { ModeEntry } from "@opentown/engine";

const SVG = "http://www.w3.org/2000/svg";

function icon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

export interface ModeSwitcher {
  show(list: ModeEntry[]): void;
}

export function createModeSwitcher(els: {
  root: HTMLElement;
  open: HTMLButtonElement;
  menu: HTMLElement;
  onPick(id: string): void;
}): ModeSwitcher {
  const { root, open, menu } = els;
  let listKey = "";
  const close = (refocus: boolean) => {
    if (menu.hidden) return;
    menu.hidden = true;
    open.setAttribute("aria-expanded", "false");
    if (refocus) open.focus();
  };
  let escapeHeld = false; // Escape closed the row and is still down: its repeats must not leave the mode
  root.addEventListener("keyup", (ev) => {
    if (ev.key === "Escape") escapeHeld = false;
  });
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>("button")];
  open.addEventListener("click", () => {
    if (!menu.hidden) return close(true);
    menu.hidden = false;
    open.setAttribute("aria-expanded", "true");
    (items().find((b) => b.getAttribute("aria-pressed") === "true") ?? items()[0])?.focus();
  });
  root.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && (!menu.hidden || (ev.repeat && escapeHeld))) {
      escapeHeld = true;
      ev.preventDefault();
      ev.stopPropagation(); // the mode underneath must not also read Escape
      return close(true);
    }
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (menu.hidden || at < 0) return;
    const step =
      ev.key === "ArrowLeft" || ev.key === "ArrowUp"
        ? -1
        : ev.key === "ArrowRight" || ev.key === "ArrowDown"
          ? 1
          : 0;
    if (!step) return;
    ev.preventDefault();
    ev.stopPropagation(); // the arrows move in the row only, not the walker or the oars
    all[(at + step + all.length) % all.length]?.focus();
  });
  // A touch or click anywhere else puts the row away.
  document.addEventListener("pointerdown", (ev) => {
    if (!root.contains(ev.target as Node)) close(false);
  });
  return {
    show(list) {
      if (list.length < 2) {
        root.hidden = true;
        close(false);
        listKey = "";
        return;
      }
      root.hidden = false;
      const now = list.find((m) => m.current) ?? list[0]!;
      const key = list.map((m) => `${m.id}${m.current ? "*" : ""}`).join(",");
      if (key === listKey) return;
      listKey = key;
      const focusedId = (document.activeElement as HTMLElement | null)?.closest("#mode-menu button")
        ? (document.activeElement as HTMLElement).dataset.mode
        : undefined;
      open.replaceChildren(icon(now.icon));
      open.setAttribute("aria-label", `Way of getting around: ${now.name}`);
      menu.replaceChildren(
        ...list.map((m) => {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.mode = m.id;
          b.title = m.name;
          b.setAttribute("aria-label", m.name);
          b.setAttribute("aria-pressed", String(m.current));
          b.append(icon(m.icon));
          b.addEventListener("click", () => {
            if (m.current) return close(true);
            // Another mode takes over: give up the focus, so its keys (Space brakes) do not also press this button.
            close(false);
            b.blur();
            open.blur();
            els.onPick(m.id);
          });
          return b;
        }),
      );
      // A redraw keeps the focus on the same mode, so a key press lands on what the person chose.
      if (focusedId)
        items()
          .find((b) => b.dataset.mode === focusedId)
          ?.focus();
    },
  };
}
