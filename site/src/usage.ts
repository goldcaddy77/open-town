// What visitors do, told to whoever listens. The page only dispatches a DOM event on the window;
// with nothing listening it changes nothing. Numbers only: never an address, an id, an area or a position.

export type UsageName = "town_loaded" | "first_walk" | "building_opened" | "credits_opened";
export type UsageProps = Record<string, number>;

export type Usage = {
  townLoaded(): void;
  firstWalk(): void;
  buildingOpened(): void;
  creditsOpened(): void;
};

type Target = Pick<EventTarget, "dispatchEvent">;

/** Whole seconds between two clock readings in milliseconds, never negative. */
const wholeSeconds = (fromMs: number, toMs: number) => Math.max(0, Math.round((toMs - fromMs) / 1000));

/** Dispatches `opentown:usage` on the target. In the picture mode (`silent`) nothing goes out. */
export function createUsage(opts: { target: Target; nowMs: () => number; silent: boolean }): Usage {
  const send = (name: UsageName, props?: UsageProps) => {
    if (opts.silent) return;
    opts.target.dispatchEvent(new CustomEvent("opentown:usage", { detail: { name, props: props ?? {} } }));
  };
  let loadedAtMs: number | null = null;
  let walked = false;
  let buildings = 0;
  return {
    townLoaded() {
      if (loadedAtMs !== null) return;
      loadedAtMs = opts.nowMs();
      // The clock of the page starts at zero when the page starts.
      send("town_loaded", { seconds_to_load: wholeSeconds(0, loadedAtMs) });
    },
    firstWalk() {
      // Walking before the town can be walked is not a walk.
      if (walked || loadedAtMs === null) return;
      walked = true;
      send("first_walk", { seconds_since_load: wholeSeconds(loadedAtMs, opts.nowMs()) });
    },
    buildingOpened() {
      buildings++;
      send("building_opened", { buildings_opened: buildings });
    },
    creditsOpened() {
      send("credits_opened");
    },
  };
}

/** True when the host has marked the page as measured. Read each time, because the host sets it after the page starts. */
export const usageMarked = (root: { dataset: DOMStringMap }) => root.dataset.usage === "on";
