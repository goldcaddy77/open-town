// The places a visitor saves on this device: a house, or an exact view, with a name, and which one the town opens
// on. Kept in the browser's own storage, one list per town. Nothing here sends anything anywhere; the only way the
// list leaves the device is the link "Copy my places" writes, which carries it after the `#` (never sent to a server).
// Pure logic: the page (main.ts) draws it, and the address parts live in ./places.
import { CameraSpec } from "@opentown/contracts";

export interface SavedPlace {
  id: string;
  name: string;
  /** A house: its building id, opened with its card and seen straight on from `camera`. Absent for a plain view. */
  thing?: string;
  /** Where to stand: for a house, the spot that sees it straight on, kept so it opens before its square has loaded. */
  camera: CameraSpec;
  view: "street" | "map";
}

export interface SavedList {
  places: SavedPlace[];
  /** The place the town opens on, or null to open where the town opens by default. */
  openId: string | null;
}

/** The most places a list holds, and the longest name: a link carrying more is cut, not trusted. */
export const MAX_PLACES = 200;
export const MAX_NAME = 80;

export const EMPTY: SavedList = { places: [], openId: null };

/** The part of the browser's storage this uses, so a test can stand one in. */
export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const storageKey = (town: string) => `opentown.saved-places.${town}`;

function cleanName(name: unknown): string {
  return typeof name === "string" ? name.trim().replace(/\s+/g, " ").slice(0, MAX_NAME) : "";
}

/** A place as stored or carried in a link, or null when it is not one. */
function readPlace(raw: unknown): SavedPlace | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const camera = CameraSpec.safeParse(r.camera);
  const name = cleanName(r.name);
  if (typeof r.id !== "string" || !r.id || !name || !camera.success) return null;
  if (r.thing !== undefined && (typeof r.thing !== "string" || !r.thing)) return null;
  return {
    id: r.id,
    name,
    ...(r.thing ? { thing: r.thing as string } : {}),
    camera: camera.data,
    view: r.view === "map" ? "map" : "street",
  };
}

/** A list from parsed JSON, or null when it is not one. Places that are not places are dropped; repeats of an id too. */
export function readList(raw: unknown): SavedList | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as SavedList).places)) return null;
  const seen = new Set<string>();
  const places: SavedPlace[] = [];
  for (const p of (raw as SavedList).places) {
    const place = readPlace(p);
    if (!place || seen.has(place.id) || places.length >= MAX_PLACES) continue;
    seen.add(place.id);
    places.push(place);
  }
  const openId = (raw as SavedList).openId;
  return { places, openId: typeof openId === "string" && seen.has(openId) ? openId : null };
}

export type LoadResult = { list: SavedList; problem: null | "blocked" | "unreadable" };

/** This town's list. Blocked storage and a list that cannot be read both give an empty list and say which. */
export function loadList(store: Store | null, town: string): LoadResult {
  if (!store) return { list: EMPTY, problem: "blocked" };
  let text: string | null;
  try {
    text = store.getItem(storageKey(town));
  } catch {
    return { list: EMPTY, problem: "blocked" };
  }
  if (text === null) return { list: EMPTY, problem: null };
  try {
    const list = readList(JSON.parse(text));
    return list ? { list, problem: null } : { list: EMPTY, problem: "unreadable" };
  } catch {
    return { list: EMPTY, problem: "unreadable" };
  }
}

/** Keeps the list; says why when it could not (storage off, or full). */
export function saveList(store: Store | null, town: string, list: SavedList): null | "blocked" | "full" {
  if (!store) return "blocked";
  try {
    store.setItem(storageKey(town), JSON.stringify(list));
    return null;
  } catch (e) {
    return e instanceof DOMException && (e.name === "QuotaExceededError" || e.code === 22)
      ? "full"
      : "blocked";
  }
}

export const newId = () => `p-${crypto.randomUUID().slice(0, 8)}`;

/** The list with one more place, at the end. The name is trimmed and cut; a blank one is refused (null). */
export function addPlace(
  list: SavedList,
  place: Omit<SavedPlace, "name"> & { name: string },
): SavedList | null {
  const name = cleanName(place.name);
  if (!name || list.places.length >= MAX_PLACES) return null;
  return { ...list, places: [...list.places, { ...place, name }] };
}

/** The list with one place renamed; a blank name, or an id not there, changes nothing. */
export function renamePlace(list: SavedList, id: string, name: string): SavedList {
  const clean = cleanName(name);
  if (!clean) return list;
  return { ...list, places: list.places.map((p) => (p.id === id ? { ...p, name: clean } : p)) };
}

export interface Removed {
  list: SavedList;
  place: SavedPlace;
  index: number;
  wasOpening: boolean;
}

/** The list without one place, and what is needed to put it back. Null for an id not there. */
export function removePlace(list: SavedList, id: string): Removed | null {
  const index = list.places.findIndex((p) => p.id === id);
  if (index < 0) return null;
  const wasOpening = list.openId === id;
  return {
    list: { places: list.places.filter((p) => p.id !== id), openId: wasOpening ? null : list.openId },
    place: list.places[index]!,
    index,
    wasOpening,
  };
}

/** Undo of `removePlace`: the place back where it was, and opening the town again if it did. */
export function restorePlace(list: SavedList, r: Removed): SavedList {
  if (list.places.some((p) => p.id === r.place.id)) return list;
  const places = [...list.places];
  places.splice(Math.min(r.index, places.length), 0, r.place);
  return { places, openId: r.wasOpening ? r.place.id : list.openId };
}

/** Marks the place the town opens on; the one already marked is unmarked (choosing it again clears it). */
export function setOpening(list: SavedList, id: string): SavedList {
  if (!list.places.some((p) => p.id === id)) return list;
  return { ...list, openId: list.openId === id ? null : id };
}

export const openingPlace = (list: SavedList): SavedPlace | null =>
  list.places.find((p) => p.id === list.openId) ?? null;

/** The list as text that can sit after a `#`: JSON in base64url. */
export function encodeList(list: SavedList): string {
  const bytes = new TextEncoder().encode(JSON.stringify(list));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The list a link carried, or null when it is not one. */
export function decodeList(text: string): SavedList | null {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return readList(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

/** The places of `incoming` this list does not have yet: the same id, house or camera counts as had, once each. */
export function addedBy(list: SavedList, incoming: SavedList): SavedPlace[] {
  const same = (p: SavedPlace, q: SavedPlace) =>
    p.id === q.id ||
    (p.thing ? p.thing === q.thing : !q.thing && JSON.stringify(p.camera) === JSON.stringify(q.camera));
  const out: SavedPlace[] = [];
  for (const p of incoming.places) if (![...list.places, ...out].some((q) => same(p, q))) out.push(p);
  return out;
}

/** The list with these places added, up to the limit. Opening place is kept as it is. */
export function mergePlaces(list: SavedList, add: SavedPlace[]): SavedList {
  return { ...list, places: [...list.places, ...add].slice(0, MAX_PLACES) };
}
