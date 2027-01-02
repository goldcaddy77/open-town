// The round map's settings as this device keeps them: one set for the whole page, not one per town, in the browser's
// own storage. The ranges and the normal values are the engine's (`cleanMapSettings`); this only reads and writes.
import { cleanMapSettings, MAP_NORMAL, type MapSettings } from "@opentown/engine";
import type { Store } from "./saved-places";

export const MAP_SETTINGS_KEY = "opentown.map-settings";

/** What is kept, or the normal values when nothing is, or it cannot be read (each part is held to its range). */
export function loadMapSettings(store: Store | null): MapSettings {
  try {
    const text = store?.getItem(MAP_SETTINGS_KEY);
    return text ? cleanMapSettings(JSON.parse(text)) : { ...MAP_NORMAL };
  } catch {
    return { ...MAP_NORMAL };
  }
}

/** Keeps the settings; says why when it could not (storage off, or full). */
export function saveMapSettings(store: Store | null, settings: MapSettings): null | "blocked" | "full" {
  if (!store) return "blocked";
  try {
    store.setItem(MAP_SETTINGS_KEY, JSON.stringify(settings));
    return null;
  } catch (e) {
    return e instanceof DOMException && (e.name === "QuotaExceededError" || e.code === 22)
      ? "full"
      : "blocked";
  }
}
