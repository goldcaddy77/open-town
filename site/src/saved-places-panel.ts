// The saved places list as the page draws it: opened from the place card, one row per place, a short menu for
// Open here, Rename and Delete (Delete offers Undo), and the buttons that save the current house or view and copy
// the list as a link. The list itself, and where it is kept, is ./saved-places.
import type { CameraSpec } from "@opentown/contracts";
import {
  addedBy,
  addPlace,
  encodeList,
  loadList,
  MAX_NAME,
  mergePlaces,
  newId,
  type Removed,
  removePlace,
  renamePlace,
  restorePlace,
  type SavedList,
  type SavedPlace,
  type Store,
  saveList,
  setOpening,
} from "./saved-places";
import { drawSettings, type SettingsDeps } from "./settings-panel";

/** What the page knows of where the visitor is, asked for when a button is tapped. */
export interface Here {
  /** The house whose card is open, with the address its card shows; null when none is. */
  house: { id: string; title: string } | null;
  /** Where the walker stands to see that house straight on; null when it cannot be worked out. */
  standingSpot(id: string): CameraSpec | null;
  camera(): CameraSpec;
  /** The name of the street nearest the visitor; null when there is none. */
  roadName(): string | null;
  view(): "street" | "map";
}

export interface PanelDeps {
  town: string;
  store: Store | null;
  button: HTMLElement;
  root: HTMLElement;
  here: Here;
  /** Moves to a place: its camera, in its view, and opens its card when it is a house. */
  goTo(place: SavedPlace): Promise<void>;
  /** The link that carries the list after the `#`. */
  linkFor(encoded: string): string;
  /** The list a link carried (null when it carried none), and whether that text could be read. */
  carried: { list: SavedList | null; unreadable: boolean } | null;
  /** Called once the carried list has been offered, so the address can let go of it. */
  onCarriedOffered(): void;
  /** What the Settings row at the end of the list opens, in this same panel. */
  settings: Omit<SettingsDeps, "back">;
}

const MESSAGES = {
  blocked: (what: string) => `This browser is not letting the page keep changes to your places, so ${what}.`,
  full: (what: string) =>
    `This device has no room left to keep your places, so ${what}. Delete a place or free some space.`,
  unreadable: "Your saved places could not be read, so the list starts empty. Saving a place replaces it.",
  readBlocked:
    "This browser is not letting the page keep places, so the list starts empty and will not be kept.",
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function mountSavedPlaces(d: PanelDeps) {
  const loaded = loadList(d.store, d.town);
  let list = loaded.list;
  // What to say above the rows: a problem, an offer of a carried list, or what just happened.
  let problem: string | null =
    loaded.problem === "unreadable"
      ? MESSAGES.unreadable
      : loaded.problem === "blocked"
        ? MESSAGES.readBlocked
        : null;
  let status: string | null = null;
  let offer: SavedList | null = null;
  let undo: Removed | null = null;
  let menuFor: string | null = null;
  let renaming: string | null = null;
  // What is typed in the name field, kept until it is saved, so no way out of the field loses it.
  let draft: { id: string; text: string } | null = null;
  let keeping = false;
  let copiedLink: string | null = null;
  let inSettings = false;

  if (d.carried) {
    if (d.carried.list) {
      const fresh = addedBy(list, d.carried.list);
      if (fresh.length) offer = { places: fresh, openId: null };
      else status = "You already have the places in this link.";
    } else status = "The places in this link could not be read.";
    d.onCarriedOffered();
  }

  const open = () => !d.root.hidden;
  const setOpen = (on: boolean) => {
    d.root.hidden = !on;
    d.button.setAttribute("aria-expanded", String(on));
    if (!on) {
      // A name that could not be kept stays in its field for the next time the list opens.
      const kept = keepDraft();
      menuFor = null;
      if (kept) renaming = null;
      undo = null;
      copiedLink = null;
      status = null;
      inSettings = false;
    }
    if (on) draw();
  };

  /** Keeps `next`; when the device will not, the list stays as it was on disk and the panel says why. */
  const commit = (next: SavedList, change = false): boolean => {
    const failed = saveList(d.store, d.town, next);
    if (failed) {
      problem = MESSAGES[failed](change ? "this change could not be kept" : "this place could not be saved");
      draw();
      return false;
    }
    problem = null;
    list = next;
    return true;
  };

  /** Keeps the typed name. False when the device refused it: the text and the field stay. A blank name changes nothing. */
  const keepDraft = (): boolean => {
    if (!draft || keeping) return true;
    const { id, text } = draft;
    const current = list.places.find((p) => p.id === id);
    let ok = true;
    if (current && text.trim() && text.trim() !== current.name) {
      keeping = true;
      ok = commit(renamePlace(list, id, text), true);
      keeping = false;
    }
    if (ok) {
      draft = null;
      if (renaming === id) renaming = null;
    }
    return ok;
  };

  const saveHere = () => {
    const house = d.here.house;
    // "Spot 2" when no street is near; the number moves on past any name already taken.
    const taken = new Set(list.places.map((p) => p.name));
    let n = list.places.length + 1;
    while (taken.has(`Spot ${n}`)) n++;
    const camera = (house && d.here.standingSpot(house.id)) || d.here.camera();
    const place: SavedPlace = {
      id: newId(),
      name: house ? house.title : d.here.roadName() || `Spot ${n}`,
      ...(house ? { thing: house.id } : {}),
      camera,
      view: house ? "street" : d.here.view(),
    };
    const next = addPlace(list, place);
    if (!next) {
      problem = "The list is full. Delete a place to save another.";
      return draw();
    }
    undo = null;
    status = null;
    if (commit(next)) renaming = place.id;
    draw();
  };

  const copyLink = async () => {
    // A name still being typed goes into the link too, so the other device gets the name this one keeps.
    keepDraft();
    const link = d.linkFor(encodeList(list));
    try {
      await navigator.clipboard.writeText(link);
      status = "Link copied. Open it on another device to add these places.";
      copiedLink = null;
    } catch {
      status = "Could not copy. Copy the link below.";
      copiedLink = link;
    }
    draw();
    if (copiedLink) d.root.querySelector<HTMLInputElement>(".link-copy")?.select();
  };

  const row = (p: SavedPlace): HTMLElement => {
    const li = el("li");
    if (renaming === p.id) {
      const form = el("form", "rename");
      const input = el("input");
      input.value = draft?.id === p.id ? draft.text : p.name;
      input.maxLength = MAX_NAME;
      input.setAttribute("aria-label", "Name");
      const done = el("button", undefined, "Save");
      done.type = "submit";
      form.append(input, done);
      input.addEventListener("input", () => {
        draft = { id: p.id, text: input.value };
      });
      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        draft = { id: p.id, text: input.value };
        // A name that cannot be kept stays in the field, with the message above it.
        if (keepDraft()) draw();
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape") return;
        ev.stopPropagation();
        draft = null;
        renaming = null;
        draw();
      });
      li.append(form);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
      return li;
    }
    const go = el("button", "go");
    go.type = "button";
    const name = el("span", undefined, p.name);
    name.title = p.name;
    go.append(name);
    if (list.openId === p.id) go.append(el("span", "sub", "The town opens here"));
    go.addEventListener("click", () => {
      setOpen(false);
      void d.goTo(p);
    });
    const more = el("button", "more", "⋯");
    more.type = "button";
    more.setAttribute("aria-label", `More for ${p.name}`);
    more.setAttribute("aria-expanded", String(menuFor === p.id));
    more.addEventListener("click", () => {
      menuFor = menuFor === p.id ? null : p.id;
      draw();
    });
    li.append(go, more);
    if (menuFor === p.id) {
      const menu = el("div", "menu");
      const item = (label: string, run: () => void) => {
        const b = el("button", undefined, label);
        b.type = "button";
        b.addEventListener("click", () => {
          menuFor = null;
          run();
          draw();
        });
        menu.append(b);
      };
      item(list.openId === p.id ? "Stop opening here" : "Open here", () => {
        commit(setOpening(list, p.id), true);
      });
      item("Rename", () => {
        renaming = p.id;
      });
      item("Delete", () => {
        const removed = removePlace(list, p.id);
        if (removed && commit(removed.list, true)) undo = removed;
      });
      li.append(menu);
    }
    return li;
  };

  const draw = () => {
    // Any button that redraws first keeps what was typed in the name field.
    keepDraft();
    // The panel's name follows what it shows.
    d.root.setAttribute("aria-label", inSettings ? "Settings" : "Saved places");
    if (inSettings) {
      drawSettings(d.root, {
        ...d.settings,
        back: () => {
          inSettings = false;
          draw();
        },
      });
      return;
    }
    const kids: HTMLElement[] = [];
    if (problem) {
      const p = el("p", "note problem", problem);
      p.setAttribute("role", "status");
      kids.push(p);
    }
    if (offer) {
      const pending = offer;
      const p = el("p", "note");
      p.setAttribute("role", "status");
      p.append(
        `This link has ${pending.places.length === 1 ? "1 place" : `${pending.places.length} places`} to add.`,
      );
      const add = el("button", undefined, "Add");
      add.type = "button";
      add.addEventListener("click", () => {
        const merged = mergePlaces(list, pending.places);
        const left = list.places.length + pending.places.length - merged.places.length;
        if (commit(merged)) {
          offer = null;
          status = left > 0 ? `Added. ${left} could not be added: the list is full.` : "Added.";
        }
        draw();
      });
      const no = el("button", undefined, "Not now");
      no.type = "button";
      no.addEventListener("click", () => {
        offer = null;
        draw();
      });
      p.append(add, no);
      kids.push(p);
    }
    if (list.places.length) {
      const ul = el("ul");
      ul.append(...list.places.map(row));
      kids.push(ul);
    } else if (!offer) kids.push(el("p", "note", "No saved places yet. Save this view to keep it here."));
    const settings = el("button", "go settings-row", "Settings");
    settings.type = "button";
    settings.addEventListener("click", () => {
      inSettings = true;
      draw();
    });
    kids.push(settings);
    if (status) {
      const p = el("p", "note", status);
      p.setAttribute("role", "status");
      kids.push(p);
    }
    if (copiedLink) {
      const input = el("input", "link-copy");
      input.readOnly = true;
      input.value = copiedLink;
      input.setAttribute("aria-label", "Link to your saved places");
      kids.push(input);
    }
    if (undo) {
      const gone = undo;
      const p = el("p", "note", `Deleted ${gone.place.name}.`);
      p.setAttribute("role", "status");
      const back = el("button", undefined, "Undo");
      back.type = "button";
      back.addEventListener("click", () => {
        if (commit(restorePlace(list, gone), true)) undo = null;
        draw();
      });
      p.append(back);
      kids.push(p);
    }
    const actions = el("div", "actions");
    const save = el("button", "primary", d.here.house ? "Save this house" : "Save this view");
    save.type = "button";
    save.addEventListener("click", saveHere);
    actions.append(save);
    if (list.places.length) {
      const copy = el("button", undefined, "Copy my places");
      copy.type = "button";
      copy.addEventListener("click", () => void copyLink());
      actions.append(copy);
    }
    kids.push(actions);
    // The rows stay where they were scrolled to, and an opened menu or a new name field is brought into view.
    const at = d.root.querySelector("ul")?.scrollTop ?? 0;
    d.root.replaceChildren(...kids);
    const rows = d.root.querySelector("ul");
    if (rows) rows.scrollTop = at;
    d.root.querySelector(".menu, .rename")?.scrollIntoView({ block: "nearest" });
  };

  d.button.addEventListener("click", () => setOpen(!open()));
  // A tap anywhere else, or Escape, puts the list away.
  document.addEventListener("pointerdown", (ev) => {
    if (open() && !d.root.contains(ev.target as Node) && !d.button.contains(ev.target as Node))
      setOpen(false);
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && open()) {
      setOpen(false);
      d.button.focus();
    }
  });
  if (offer || status) setOpen(true);

  return { open: () => setOpen(true) };
}
