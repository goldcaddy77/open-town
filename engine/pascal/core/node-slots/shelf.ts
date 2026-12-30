// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SlotDeclaration } from '../../stand-ins'
import { ShelfNode } from '../schema/nodes/shelf'

// Visual parity with the retired DEFAULT_SHELF_MATERIAL (off-white).
export const SHELF_SLOT_DEFAULT_COLOR = '#ffffff'

/** Which slots a given shelf actually exposes (depends on style/flags). */
export function shelfSlots(node: ShelfNode): SlotDeclaration[] {
  const slots: SlotDeclaration[] = [
    { slotId: 'shelves', label: 'Shelves', default: SHELF_SLOT_DEFAULT_COLOR },
  ]
  const hasFrame = !(node.style === 'wall-shelf' && node.bracketStyle === 'hidden')
  if (hasFrame) slots.push({ slotId: 'frame', label: 'Frame', default: SHELF_SLOT_DEFAULT_COLOR })
  const hasBack = node.style === 'cubby' || (node.style === 'bookshelf' && node.withBack)
  if (hasBack) slots.push({ slotId: 'back', label: 'Back', default: SHELF_SLOT_DEFAULT_COLOR })
  return slots
}
