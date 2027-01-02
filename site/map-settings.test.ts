// The round map's settings as kept on the device: normal values, ranges, and storage that fails.
import { expect, test } from "bun:test";
import { cleanMapSettings, fitMapSize, MAP_NORMAL } from "@opentown/engine";
import { loadMapSettings, MAP_SETTINGS_KEY, saveMapSettings } from "./src/map-settings";
import type { Store } from "./src/saved-places";

const mem = (): Store & { text: Record<string, string> } => {
  const text: Record<string, string> = {};
  return { text, getItem: (k) => text[k] ?? null, setItem: (k, v) => void (text[k] = v) };
};

test("nothing kept gives 200 m, 120 px, shown, turning", () => {
  expect(loadMapSettings(mem())).toEqual({ radiusM: 200, sizePx: 120, shown: true, turns: true });
  expect(loadMapSettings(null)).toEqual({ ...MAP_NORMAL });
});

test("what is saved comes back, and each part is held to its range", () => {
  const s = mem();
  expect(saveMapSettings(s, { radiusM: 350, sizePx: 90, shown: false, turns: false })).toBeNull();
  expect(loadMapSettings(s)).toEqual({ radiusM: 350, sizePx: 90, shown: false, turns: false });
  expect(cleanMapSettings({ radiusM: 10, sizePx: 999 })).toMatchObject({ radiusM: 50, sizePx: 160 });
  expect(cleanMapSettings({ radiusM: 501 }).radiusM).toBe(500);
  expect(cleanMapSettings({ radiusM: "x", shown: "no" })).toEqual({ ...MAP_NORMAL });
});

test("unreadable text and refusing storage give normal values and a reason", () => {
  const s = mem();
  s.text[MAP_SETTINGS_KEY] = "{oops";
  expect(loadMapSettings(s)).toEqual({ ...MAP_NORMAL });
  const refusing: Store = {
    getItem: () => {
      throw new Error("no");
    },
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  };
  expect(loadMapSettings(refusing)).toEqual({ ...MAP_NORMAL });
  expect(saveMapSettings(refusing, MAP_NORMAL)).toBe("full");
  expect(saveMapSettings(null, MAP_NORMAL)).toBe("blocked");
});

test("the size is held so the stick and the map never meet, on a phone and beside a card", () => {
  const meets = (size: number, width: number, right: number) => 22 + size + 2 > width - right - size - 2;
  // Room enough: the asked size stands.
  expect(fitMapSize(160, 390, 22)).toBe(160);
  expect(fitMapSize(160, 744, 22)).toBe(160);
  // Too narrow: held smaller, and the two discs stay apart (360 and 320 wide phones, a tablet beside the card).
  for (const [width, right] of [
    [360, 22],
    [320, 22],
    [744, 408],
    [720, 408],
  ] as const) {
    const fit = fitMapSize(160, width, right);
    expect(fit).toBeLessThan(160);
    expect([width, meets(fit, width, right)]).toEqual([width, false]);
  }
  // Never below the smallest the menu offers.
  expect(fitMapSize(120, 200, 22)).toBe(80);
});
