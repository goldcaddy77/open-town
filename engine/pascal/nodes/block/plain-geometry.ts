// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type PlainGeometryBuilder } from '../../core/geometry/types'
import { BlockNode } from '../../core/schema/nodes/block'
import { finishGeometryDraft } from '../shared/geometry-draft'
import { type RecipeDependencies } from '../shared/recipe-dependencies'
import { buildBlockGeometry } from './recipe'

export const buildPlainBlockGeometry: PlainGeometryBuilder<BlockNode, RecipeDependencies> = (
  input,
) => finishGeometryDraft(buildBlockGeometry(input.node), input)
