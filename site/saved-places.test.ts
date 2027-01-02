// The saved places list: what is kept, what comes back, and what happens when the device will not keep it.
// Plain functions with a stand-in for the browser's storage; the page around it is tested in tests/e2e.
import { expect, test } from "bun:test";
import {
  addedBy,
  addPlace,
  decodeList,
  EMPTY,
  encodeList,
  loadList,
  MAX_NAME,
  MAX_PLACES,
  mergePlaces,
  openingPlace,
  readList,
  removePlace,
  renamePlace,
  restorePlace,
  type SavedList,
  type SavedPlace,
  type Store,
  saveList,
  setOpening,
  storageKey,
} from "./src/saved-places";

const camera = (e: number) => ({
  position: { e, n: 5, u: 1.6 },
  yaw_deg: 90,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
});
const place = (id: string, extra: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  name: `Place ${id}`,
  camera: camera(1),
  view: "street",
  ...extra,
});
const listOf = (...ids: string[]): SavedList => ({ places: ids.map((i) => place(i)), openId: null });
const memory = (): Store & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};

test("a saved list comes back as it was kept, one list per town", () => {
  const store = memory();
  const list: SavedList = {
    places: [place("a", { thing: "b-1" }), place("b", { view: "map" })],
    openId: "a",
  };
  expect(saveList(store, "testville", list)).toBeNull();
  expect(loadList(store, "testville")).toEqual({ list, problem: null });
  expect(loadList(store, "otherville")).toEqual({ list: EMPTY, problem: null });
  expect(storageKey("testville")).not.toBe(storageKey("otherville"));
});

test("blocked storage reads as an empty list and says so, and saving says it was blocked", () => {
  expect(loadList(null, "testville")).toEqual({ list: EMPTY, problem: "blocked" });
  expect(saveList(null, "testville", listOf("a"))).toBe("blocked");
  const throws: Store = {
    getItem() {
      throw new DOMException("denied", "SecurityError");
    },
    setItem() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  expect(loadList(throws, "testville")).toEqual({ list: EMPTY, problem: "blocked" });
  expect(saveList(throws, "testville", listOf("a"))).toBe("blocked");
});

test("a full device says it is full, and keeps what was there", () => {
  const store = memory();
  saveList(store, "testville", listOf("a"));
  const full: Store = {
    getItem: store.getItem,
    setItem() {
      throw new DOMException("quota", "QuotaExceededError");
    },
  };
  expect(saveList(full, "testville", listOf("a", "b"))).toBe("full");
  expect(loadList(store, "testville").list.places.map((p) => p.id)).toEqual(["a"]);
});

test("a list that cannot be read is empty and says so; bad places and repeats are dropped", () => {
  for (const text of ["not json", "42", '{"places":"x"}', "null"]) {
    const store = memory();
    store.data.set(storageKey("testville"), text);
    expect(loadList(store, "testville")).toEqual({ list: EMPTY, problem: "unreadable" });
  }
  const mixed = {
    places: [
      place("a"),
      { id: "b", name: "  ", camera: camera(1) },
      { ...place("c"), camera: { nope: 1 } },
      place("a"),
    ],
    openId: "gone",
  };
  expect(readList(mixed)).toEqual({ places: [place("a")], openId: null });
});

test("adding trims and cuts a name, refuses a blank one and a list past the limit", () => {
  expect(addPlace(EMPTY, place("a", { name: "   " }))).toBeNull();
  const long = addPlace(EMPTY, place("a", { name: `  ${"x".repeat(MAX_NAME + 20)}  ` }));
  expect(long?.places[0]?.name).toHaveLength(MAX_NAME);
  const atLimit: SavedList = {
    places: Array.from({ length: MAX_PLACES }, (_, i) => place(`p${i}`)),
    openId: null,
  };
  expect(addPlace(atLimit, place("one-more"))).toBeNull();
  expect(addPlace({ ...atLimit, places: atLimit.places.slice(1) }, place("one-more"))?.places).toHaveLength(
    MAX_PLACES,
  );
});

test("rename, open here and delete with undo put everything back as it was", () => {
  let list = setOpening(listOf("a", "b", "c"), "b");
  expect(openingPlace(list)?.id).toBe("b");
  expect(setOpening(list, "b").openId).toBeNull();
  expect(setOpening(list, "missing")).toBe(list);
  expect(renamePlace(list, "a", "  Home  ").places[0]?.name).toBe("Home");
  expect(renamePlace(list, "a", "   ")).toBe(list);

  const gone = removePlace(list, "b")!;
  expect(gone.list.places.map((p) => p.id)).toEqual(["a", "c"]);
  expect(gone.list.openId).toBeNull();
  expect(removePlace(list, "missing")).toBeNull();
  list = restorePlace(gone.list, gone);
  expect(list.places.map((p) => p.id)).toEqual(["a", "b", "c"]);
  expect(list.openId).toBe("b");
  // Undo done twice adds nothing.
  expect(restorePlace(list, gone)).toBe(list);
});

test("the copied link carries the list, names with any letters included, and a bad one is refused", () => {
  const list: SavedList = {
    places: [place("a", { name: "Café \u00e9t\u00e9 ☕", thing: "b-1" })],
    openId: "a",
  };
  const text = encodeList(list);
  expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(decodeList(text)).toEqual(list);
  expect(decodeList("!!!")).toBeNull();
  expect(decodeList(encodeList({ places: [], openId: null }))).toEqual(EMPTY);
  expect(decodeList(btoa("[1,2]"))).toBeNull();
});

test("a carried list adds only the places this device lacks, and never past the limit", () => {
  const mine = listOf("a", "b");
  const theirs: SavedList = {
    places: [
      place("a"),
      place("z1", { thing: "b-9" }),
      place("z2", { camera: camera(7) }),
      place("z3", { thing: "b-9" }),
    ],
    openId: "z1",
  };
  const fresh = addedBy(mine, theirs);
  expect(fresh.map((p) => p.id)).toEqual(["z1", "z2"]);
  // The same house under another id is the house already had once it is added.
  expect(addedBy(mergePlaces(mine, fresh), theirs)).toEqual([]);
  const merged = mergePlaces(
    { places: Array.from({ length: MAX_PLACES }, (_, i) => place(`p${i}`)), openId: null },
    fresh,
  );
  expect(merged.places).toHaveLength(MAX_PLACES);
  expect(mergePlaces(setOpening(mine, "a"), fresh).openId).toBe("a");
});
