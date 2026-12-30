// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { DoorNode } from '../schema/nodes/door'
import { DoorType } from '../schema/nodes/opening-types'

export const SECTIONAL_GARAGE_RENDER_OPEN_SCALE = 0.88

export function clampDoorOperationState(value: number | undefined) {
  return Math.max(0, Math.min(1, value ?? 0))
}

export function getDoorRenderOpenAmount(
  doorType: DoorType | DoorNode['doorType'],
  operationState: number | undefined,
) {
  const openAmount = clampDoorOperationState(operationState)
  return doorType === 'garage-sectional'
    ? openAmount * SECTIONAL_GARAGE_RENDER_OPEN_SCALE
    : openAmount
}
