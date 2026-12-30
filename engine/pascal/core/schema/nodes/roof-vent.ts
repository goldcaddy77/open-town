// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { recipeConstruction } from '../construction'
import { isNativeConstruction } from '../element-base-kinds'
import { BoxVentConstruction } from './box-vent'
import { EyebrowVentConstruction } from './eyebrow-vent'
import { RidgeVentConstruction, RidgeVentNode } from './ridge-vent'
import { TurbineVentConstruction } from './turbine-vent'
import { z } from 'zod'

export const roofVentRecipes = {
  'box-vent': BoxVentConstruction,
  'eyebrow-vent': EyebrowVentConstruction,
  'ridge-vent': RidgeVentConstruction,
  'turbine-vent': TurbineVentConstruction,
}

export const RoofVentNode = recipeConstruction('roof-vent', roofVentRecipes)

export type RoofVentNode = z.infer<typeof RoofVentNode>

export function isRidgeVent(node: unknown): node is RidgeVentNode {
  return (
    isNativeConstruction(node) && node.shapeSource.recipeId === 'ridge-vent' && 'position' in node
  )
}
