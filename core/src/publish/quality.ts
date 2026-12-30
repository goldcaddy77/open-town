// The quality report a release carries for its described houses: pure, over the values being published.
import { House, type HouseQuality } from "@opentown/contracts";

/** Issue codes for parts the composer refused: they are in the description and not on the house. */
export const DROPPED_CODES: readonly string[] = ["part_on_party_wall", "invalid_part"];

/**
 * `drawn` is one entry per building the release draws: its published `house` value, or nothing. A value that
 * is not a valid house counts as not described. A building is described when it has at least one part.
 */
export function houseQuality(drawn: readonly unknown[]): HouseQuality {
  const q: HouseQuality = {
    buildings: drawn.length,
    described: 0,
    share: 0,
    homes: 0,
    parts: { own: 0, plan: 0 },
    issues: {},
    dropped: 0,
  };
  for (const raw of drawn) {
    const h = raw === undefined || raw === null ? null : House.safeParse(raw);
    if (!h?.success || !h.data.parts.length) continue;
    q.described++;
    q.homes += h.data.homes.length;
    for (const p of h.data.parts) q.parts[p.p[3]]++;
    for (const i of h.data.issues) {
      q.issues[i.code] = (q.issues[i.code] ?? 0) + 1;
      if (DROPPED_CODES.includes(i.code)) q.dropped++;
    }
  }
  q.share = q.buildings ? Math.round((q.described / q.buildings) * 1000) / 1000 : 0;
  q.issues = Object.fromEntries(Object.entries(q.issues).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return q;
}

/** A part a confirmed claim describes that the composer refused: the building, the home and the part. */
export interface ConfirmedDrop {
  building: string;
  home?: string;
  part?: string;
  message: string;
}

/** The refused confirmed parts of the buildings a release draws; `drawn` pairs each building's name with its house. */
export function confirmedDrops(drawn: readonly { building: string; house: unknown }[]): ConfirmedDrop[] {
  const out: ConfirmedDrop[] = [];
  for (const { building, house } of drawn) {
    const h = house === undefined || house === null ? null : House.safeParse(house);
    if (!h?.success) continue;
    for (const i of h.data.issues)
      if (i.confirmed && DROPPED_CODES.includes(i.code))
        out.push({
          building,
          ...(i.home ? { home: i.home } : {}),
          ...(i.id ? { part: i.id } : {}),
          message: i.message,
        });
  }
  return out;
}

/** The message that stops a release over refused confirmed parts; it names each building and part. */
export function confirmedDropsMessage(drops: readonly ConfirmedDrop[]): string {
  const list = drops.map(
    (d) => `${d.building}${d.home ? `/${d.home}` : ""} part ${d.part ?? "?"}: ${d.message}`,
  );
  return `parts a confirmed claim describes were dropped from their house: ${list.join("; ")}`;
}
