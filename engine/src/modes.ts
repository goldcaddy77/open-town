// The list the mode switcher shows: the modes the town enables AND this build has, that can be used from here now,
// with the mode running now always in it. A mode the town lists and the build lacks (no `mode.ts`, no code) is left
// out without a word, so a town may list its modes before they are all built.
import type { ModeHere, ModeInfo } from "./feature";
import { PANEL_FEATURE_IDS, type StartPoint, startPointNear } from "./start-points";

export interface ModeEntry {
  id: string;
  name: string;
  icon: string[];
  /** True for the mode running now. */
  current: boolean;
}

export function listModes(
  /** The feature ids the town enables and the build has code for, in the town's order. */
  enabled: readonly string[],
  /** What the build knows about each mode, by id. */
  infos: Readonly<Record<string, ModeInfo | undefined>>,
  currentId: string,
  at: { e: number; n: number },
  startPoints: readonly StartPoint[],
): ModeEntry[] {
  const out: ModeEntry[] = [];
  for (const id of enabled) {
    const info = infos[id];
    if (!info || PANEL_FEATURE_IDS.includes(id)) continue;
    const current = id === currentId;
    const here: ModeHere = {
      e: at.e,
      n: at.n,
      startPoint: startPointNear(
        startPoints.filter((p) => p.featureId === id),
        at.e,
        at.n,
      ),
    };
    if (current || info.usable(here)) out.push({ id, name: info.name, icon: info.icon, current });
  }
  return out;
}
