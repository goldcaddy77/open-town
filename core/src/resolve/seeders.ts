/** The two packs the resolver writes itself. Only these exact names are seeder output. */
export const SEEDER_DERIVED = "core-derived";
export const SEEDER_ESTIMATES = "core-estimates";

export const isSeederPack = (name: string): boolean => name === SEEDER_DERIVED || name === SEEDER_ESTIMATES;

/**
 * Merge pack settings: `core` kind packs (defaults, key packs) first, then every other pack by
 * ascending precedence, so the town's own setting wins over a key pack's.
 */
export function mergeSettings(
  packs: { precedence: number; manifest: { kind: string; settings?: Record<string, unknown> } }[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const byPrecedence = [...packs].sort((a, b) => a.precedence - b.precedence);
  for (const v of byPrecedence) if (v.manifest.kind === "core") Object.assign(out, v.manifest.settings);
  for (const v of byPrecedence) if (v.manifest.kind !== "core") Object.assign(out, v.manifest.settings);
  return out;
}
