// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SlotDeclaration } from '../../stand-ins'
import { ElevatorNode } from '../schema/nodes/elevator'
import { getResolvedElevatorDoorPanelStyle, getResolvedElevatorShaftStyle } from '../systems/elevator/elevator-geometry'

export const ELEVATOR_CAB_SLOT_DEFAULT = 'library:preset-softwhite'

export const ELEVATOR_DOORS_SLOT_DEFAULT = 'library:metal-steel'

export const ELEVATOR_SHAFT_SLOT_DEFAULT = 'library:preset-lightgrey'

export const ELEVATOR_GLASS_SLOT_DEFAULT = 'library:preset-glass'

export function elevatorSlots(node: ElevatorNode): SlotDeclaration[] {
  const slots: SlotDeclaration[] = [
    { slotId: 'cab', label: 'Cab', default: ELEVATOR_CAB_SLOT_DEFAULT },
    { slotId: 'doors', label: 'Doors', default: ELEVATOR_DOORS_SLOT_DEFAULT },
    { slotId: 'shaft', label: 'Shaft', default: ELEVATOR_SHAFT_SLOT_DEFAULT },
  ]

  const hasGlass =
    getResolvedElevatorShaftStyle(node.shaftStyle) === 'glass' ||
    getResolvedElevatorDoorPanelStyle(node.doorPanelStyle) === 'glass-frame'

  if (hasGlass)
    slots.push({ slotId: 'glass', label: 'Glass', default: ELEVATOR_GLASS_SLOT_DEFAULT })

  return slots
}
