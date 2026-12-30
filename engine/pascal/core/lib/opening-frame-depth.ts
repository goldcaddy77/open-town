// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { DoorNode } from '../schema/nodes/door'
import { WindowNode } from '../schema/nodes/window'

type FrameDepthOpening = Pick<DoorNode | WindowNode, 'frameDepth'>

/**
 * The depth a door's or window's frame runs through its wall. An explicit
 * `frameDepth` is kept as stored; left out, the frame is the host wall's
 * thickness exactly.
 */
export function resolveOpeningFrameDepth(
  opening: FrameDepthOpening,
  wallThickness: number,
): number {
  return opening.frameDepth ?? wallThickness
}
