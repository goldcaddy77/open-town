// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { buildGuardChassis, type GuardBox, type GuardRail, type Vec3 } from './guard-path'

export type BoardsGuardOptions = {
  railHeight: number
  /** Metres between posts along the run; omit (or Infinity) for ends only. */
  postSpacing?: number
  topPost?: boolean
  postThrough?: boolean
  /** Metres the members run past the top vertex, along the final slope. */
  reach?: number
}

// Dressed deck lumber, in metres.
const POST = 0.0889

// 4x4
const POST_EMBED = 0.05

// the post foot runs this far below the nosing line
const CAP_W = 0.1397

// 2x6 cap, laid flat
const CAP_T = 0.0381

const BOARD_W = 0.019

// 1x6 board on the flat: thin across the run
const BOARD_D = 0.1397

// its vertical face height
const BOARD_GAP = 0.0889

// clear gap below the lowest board and between courses
const POST_ABOVE_CAP = 0.0762

// a through-post stands this far above the cap…
const POST_CAP_T = 0.0254

// …under a 1 in cap of its own
const POST_CAP_OVERHANG = 0.0508

/** The board guard's members, bottom-to-top: a stack of 1x6 board courses held
 * off the nosing line by `BOARD_GAP`, then the flat 2x6 cap. Each is a rail that
 * follows the path, so a corner gets a fitting block per course. Shared with the
 * flight connector so a bridge carries the same courses as the guards it joins. */
export function boardsGuardRails(railHeight: number): GuardRail[] {
  const rails: GuardRail[] = []
  const capUnderside = railHeight - CAP_T
  for (
    let bottom = BOARD_GAP;
    bottom + BOARD_D <= capUnderside + 1e-6;
    bottom += BOARD_D + BOARD_GAP
  )
    rails.push({ y: bottom + BOARD_D / 2, across: BOARD_W, vertical: BOARD_D })
  rails.push({ y: railHeight - CAP_T / 2, across: CAP_W, vertical: CAP_T })
  return rails
}

export function buildBoardsGuard(points: Vec3[], options: BoardsGuardOptions): GuardBox[] {
  const { railHeight } = options
  const chassis = buildGuardChassis(
    points,
    options,
    boardsGuardRails(railHeight),
    {
      width: POST,
      embed: POST_EMBED,
      top: -CAP_T,
      throughTop: POST_ABOVE_CAP,
      capThickness: POST_CAP_T,
      capOverhang: POST_CAP_OVERHANG,
    },
    {},
  )
  if (!chassis) return []
  const { path, boxes } = chassis
  if (path.kind === 'pivot') return boxes

  return boxes
}
