// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SlotDeclaration } from '../../stand-ins'
import { ProceduralItemNode } from '../procedural-items/node'

export function proceduralItemSlots(node: ProceduralItemNode): SlotDeclaration[] {
  return node.recipe.slots.map((s) => ({ slotId: s.id, label: s.label, default: s.color }))
}
