// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ProceduralItemNode } from '../../procedural-items/node'
import { BaseNode, nodeType, objectId } from '../base'
import { BeamNode } from './beam'
import { BlockNode } from './block'
import { CeilingNode } from './ceiling'
import { ColumnNode } from './column'
import { ConstructionDimensionNode } from './construction-dimension'
import { DuctFittingNode } from './duct-fitting'
import { DuctSegmentNode } from './duct-segment'
import { DuctTerminalNode } from './duct-terminal'
import { FenceNode } from './fence'
import { FloorOpeningNode } from './floor-opening'
import { GuideNode } from './guide'
import { HvacEquipmentNode } from './hvac-equipment'
import { ImportedMeshNode } from './imported-mesh'
import { ItemNode } from './item'
import { LinesetNode } from './lineset'
import { LiquidLineNode } from './liquid-line'
import { MeasurementNode } from './measurement'
import { PipeFittingNode } from './pipe-fitting'
import { PipeSegmentNode } from './pipe-segment'
import { PipeTrapNode } from './pipe-trap'
import { RoofNode } from './roof'
import { ScanNode } from './scan'
import { SeparatorNode } from './separator'
import { ShelfNode } from './shelf'
import { SlabNode } from './slab'
import { SpawnNode } from './spawn'
import { StairNode } from './stair'
import { StructuralGridNode } from './structural-grid'
import { WallNode } from './wall'
import { ZoneNode } from './zone'
import { default as dedent } from 'dedent'
import { z } from 'zod'

type CoreLevelChildId =
  | WallNode['id']
  | SeparatorNode['id']
  | FloorOpeningNode['id']
  | FenceNode['id']
  | ColumnNode['id']
  | BeamNode['id']
  | ConstructionDimensionNode['id']
  | BlockNode['id']
  | StructuralGridNode['id']
  | ItemNode['id']
  | ProceduralItemNode['id']
  | ImportedMeshNode['id']
  | ZoneNode['id']
  | SlabNode['id']
  | CeilingNode['id']
  | RoofNode['id']
  | StairNode['id']
  | ScanNode['id']
  | GuideNode['id']
  | MeasurementNode['id']
  | SpawnNode['id']
  | ShelfNode['id']
  | DuctSegmentNode['id']
  | DuctFittingNode['id']
  | DuctTerminalNode['id']
  | HvacEquipmentNode['id']
  | LinesetNode['id']
  | LiquidLineNode['id']
  | PipeSegmentNode['id']
  | PipeFittingNode['id']
  | PipeTrapNode['id']

const LevelChildId = z.string().transform((id) => id as CoreLevelChildId)

export const DEFAULT_LEVEL_BASE_ELEVATION = 0

export const LevelNode = BaseNode.extend({
  id: objectId('level'),
  type: nodeType('level'),
  // The node registry owns child-kind validity. Persisted level relationships
  // must also admit IDs minted by plugins that core cannot enumerate.
  children: z.array(LevelChildId).default([]),
  // Specific props
  level: z.number().default(0),
  baseElevation: z
    .number()
    .default(DEFAULT_LEVEL_BASE_ELEVATION)
    .describe("Additive Y offset in meters applied above this level's computed stack position."),
  /**
   * Stored storey height in meters (floor-to-floor). No zod default on
   * purpose: absence marks unmigrated legacy data and gates the load-time
   * migration; a schema default would materialize silently through .parse().
   */
  height: z.number().optional(),
}).describe(
  dedent`
  Level node - used to represent a level in the building
  - children: array of architectural, equipment, and MEP distribution nodes
  - level: level number
  - baseElevation: additive Y offset in meters above the computed stack position
  - height: storey height in meters (floor-to-floor); absent only on unmigrated legacy data
  `,
)

export type LevelNode = z.infer<typeof LevelNode>
