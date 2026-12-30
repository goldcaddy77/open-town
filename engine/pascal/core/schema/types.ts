// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ProceduralItemNode } from '../procedural-items/node'
import { isConstructionPipe, type ConstructionPipe } from './construction'
import { BeamConstruction } from './nodes/beam'
import { BlockNode } from './nodes/block'
import { BuildingNode } from './nodes/building'
import { CabinetModuleNode, CabinetNode } from './nodes/cabinet'
import { CeilingNode } from './nodes/ceiling'
import { ChimneyConstruction } from './nodes/chimney'
import { ColumnConstruction } from './nodes/column'
import { ConstructionDimensionNode } from './nodes/construction-dimension'
import { CupolaConstruction } from './nodes/cupola'
import { DoorConstruction } from './nodes/door'
import { DormerNode } from './nodes/dormer'
import { DownspoutConstruction } from './nodes/downspout'
import { DuctFittingConstruction } from './nodes/duct-fitting'
import { DuctSegmentConstruction } from './nodes/duct-segment'
import { DuctTerminalConstruction } from './nodes/duct-terminal'
import { ClassElementNode, ElementNode, ElementTypeNode } from './nodes/element'
import { ElevatorNodeConstruction } from './nodes/elevator'
import { FenceNode } from './nodes/fence'
import { FenceGateNode, FenceOpeningNode } from './nodes/fence-feature'
import { FloorOpeningNode } from './nodes/floor-opening'
import { GuideNode } from './nodes/guide'
import { GutterConstruction } from './nodes/gutter'
import { HedgeNode } from './nodes/hedge'
import { HvacEquipmentConstruction } from './nodes/hvac-equipment'
import { ImportedMeshNode } from './nodes/imported-mesh'
import { ItemNode } from './nodes/item'
import { LawnNode } from './nodes/lawn'
import { LeanToExtensionNode } from './nodes/lean-to-extension'
import { LevelNode } from './nodes/level'
import { LinesetConstruction } from './nodes/lineset'
import { LiquidLineConstruction } from './nodes/liquid-line'
import { MeasurementNode } from './nodes/measurement'
import { PipeFittingConstruction } from './nodes/pipe-fitting'
import { PipeSegmentConstruction } from './nodes/pipe-segment'
import { PipeTrapConstruction } from './nodes/pipe-trap'
import { PlantingNode } from './nodes/planting'
import { RobotNode } from './nodes/robot'
import { RockNode } from './nodes/rock'
import { RoofConstruction } from './nodes/roof'
import { RoofSegmentConstruction } from './nodes/roof-segment'
import { RoofVentNode } from './nodes/roof-vent'
import { ScanNode } from './nodes/scan'
import { SeparatorNode } from './nodes/separator'
import { ShelfNode } from './nodes/shelf'
import { SiteNode } from './nodes/site'
import { SkylightConstruction } from './nodes/skylight'
import { SlabConstruction } from './nodes/slab'
import { SolarPanelConstruction } from './nodes/solar-panel'
import { SpawnNode } from './nodes/spawn'
import { StairNodeConstruction } from './nodes/stair'
import { StairSegmentNodeConstruction } from './nodes/stair-segment'
import { StructuralGridNode } from './nodes/structural-grid'
import { TreeNode } from './nodes/tree'
import { UnitNode } from './nodes/unit'
import { WallConstruction } from './nodes/wall'
import { WindowConstruction } from './nodes/window'
import { ZoneNode } from './nodes/zone'
import { default as z } from 'zod'

/** Authored nodes default a literal; class elements name one value of a shared enum. */
type NodeMember = z.ZodObject<
  {
    type: z.ZodDefault<z.ZodLiteral<string>> | z.ZodLiteral<string> | z.ZodEnum
  } & z.core.$ZodLooseShape
>

/** The same schema with the discriminator narrowed back to its bare literal. */
type BareDiscriminator<T extends NodeMember> = z.ZodObject<
  Omit<T['shape'], 'type'> & {
    type: T['shape']['type'] extends z.ZodDefault<infer D> ? D : T['shape']['type']
  }
>

/**
 * Assembles the node union on non-overlapping, defined discriminators.
 *
 * `nodeType()` defaults the literal so a per-kind schema can fill `type` in
 * (`WallNode.parse({ start, end })`), but a `.default()`-wrapped discriminator
 * also claims `undefined` from zod 4.5 on (upstream #6432). With 48 members
 * doing it, the union's lazily-built discriminator map collides on
 * `undefined` and throws `Duplicate discriminator value` — as a plain Error,
 * so it escapes `safeParse` and surfaces as a crash at the first parse.
 *
 * Defaulted members are projected to a clone whose `type` is the bare
 * literal. Enum discriminators already require a type and pass through. Per-kind schemas keep their default; only the union's view of the
 * discriminator narrows. `safeExtend` retains member refinements, including
 * procedural recipe/parameter validation. Metadata lives in zod's global registry keyed by
 * instance, so `.describe()` text has to be carried over to the clone by hand.
 */
export const nodeUnion = <
  const T extends readonly [NodeMember | ConstructionPipe, ...(NodeMember | ConstructionPipe)[]],
>(
  members: T,
) =>
  z.discriminatedUnion(
    'type',
    members.map((member) => {
      if (isConstructionPipe(member) || !(member.shape.type instanceof z.ZodDefault)) return member
      const projected = member.safeExtend({ type: member.shape.type.unwrap() })
      const meta = z.globalRegistry.get(member)
      return meta ? projected.meta(meta) : projected
    }) as { [K in keyof T]: T[K] extends NodeMember ? BareDiscriminator<T[K]> : T[K] },
  )

// Name the schema types so declaration emit references them instead of
// serializing the entire Zod graph for every member.
type Members = readonly [
  typeof SiteNode,
  typeof BuildingNode,
  typeof ElevatorNodeConstruction,
  typeof UnitNode,
  typeof LevelNode,
  typeof LeanToExtensionNode,
  typeof ColumnConstruction,
  typeof BeamConstruction,
  typeof ConstructionDimensionNode,
  typeof BlockNode,
  typeof StructuralGridNode,
  typeof WallConstruction,
  typeof SeparatorNode,
  typeof FloorOpeningNode,
  typeof FenceNode,
  typeof FenceGateNode,
  typeof FenceOpeningNode,
  typeof CabinetNode,
  typeof CabinetModuleNode,
  typeof ItemNode,
  typeof ProceduralItemNode,
  typeof ImportedMeshNode,
  typeof ZoneNode,
  typeof SlabConstruction,
  typeof HedgeNode,
  typeof LawnNode,
  typeof PlantingNode,
  typeof TreeNode,
  typeof RockNode,
  typeof CeilingNode,
  typeof RoofConstruction,
  typeof RoofSegmentConstruction,
  typeof ShelfNode,
  typeof StairNodeConstruction,
  typeof StairSegmentNodeConstruction,
  typeof ScanNode,
  typeof GuideNode,
  typeof MeasurementNode,
  typeof SpawnNode,
  typeof WindowConstruction,
  typeof DoorConstruction,
  typeof RoofVentNode,
  typeof CupolaConstruction,
  typeof GutterConstruction,
  typeof ChimneyConstruction,
  typeof SolarPanelConstruction,
  typeof SkylightConstruction,
  typeof DormerNode,
  typeof DownspoutConstruction,
  typeof DuctSegmentConstruction,
  typeof DuctFittingConstruction,
  typeof DuctTerminalConstruction,
  typeof HvacEquipmentConstruction,
  typeof LinesetConstruction,
  typeof LiquidLineConstruction,
  typeof PipeSegmentConstruction,
  typeof PipeFittingConstruction,
  typeof PipeTrapConstruction,
  typeof RobotNode,
  typeof ElementNode,
  typeof ClassElementNode,
  typeof ElementTypeNode,
]

const members: Members = [
  SiteNode,
  BuildingNode,
  ElevatorNodeConstruction,
  UnitNode,
  LevelNode,
  LeanToExtensionNode,
  ColumnConstruction,
  BeamConstruction,
  ConstructionDimensionNode,
  BlockNode,
  StructuralGridNode,
  WallConstruction,
  SeparatorNode,
  FloorOpeningNode,
  FenceNode,
  FenceGateNode,
  FenceOpeningNode,
  CabinetNode,
  CabinetModuleNode,
  ItemNode,
  ProceduralItemNode,
  ImportedMeshNode,
  ZoneNode,
  SlabConstruction,
  HedgeNode,
  LawnNode,
  PlantingNode,
  TreeNode,
  RockNode,
  CeilingNode,
  RoofConstruction,
  RoofSegmentConstruction,
  ShelfNode,
  StairNodeConstruction,
  StairSegmentNodeConstruction,
  ScanNode,
  GuideNode,
  MeasurementNode,
  SpawnNode,
  WindowConstruction,
  DoorConstruction,
  RoofVentNode,
  CupolaConstruction,
  GutterConstruction,
  ChimneyConstruction,
  SolarPanelConstruction,
  SkylightConstruction,
  DormerNode,
  DownspoutConstruction,
  DuctSegmentConstruction,
  DuctFittingConstruction,
  DuctTerminalConstruction,
  HvacEquipmentConstruction,
  LinesetConstruction,
  LiquidLineConstruction,
  PipeSegmentConstruction,
  PipeFittingConstruction,
  PipeTrapConstruction,
  RobotNode,
  ElementNode,
  ClassElementNode,
  ElementTypeNode,
]

export const AnyNode: ReturnType<typeof nodeUnion<typeof members>> = nodeUnion(members)

export type AnyNode = z.infer<typeof AnyNode>

export type AnyNodeId = AnyNode['id']

/** One member schema of `AnyNode`, discriminator already projected to a bare literal. */
export type AnyNodeOption = (typeof AnyNode)['options'][number]

/** All kinds accepted by one member; class elements share an enum discriminator. */
export function nodeKindsOf<O extends AnyNodeOption | ConstructionPipe>(
  option: O,
): readonly O['shape']['type']['_output'][] {
  return option.shape.type instanceof z.ZodEnum
    ? option.shape.type.options
    : [option.shape.type.value]
}

export const ANY_NODE_KINDS: ReadonlySet<string> = new Set(AnyNode.options.flatMap(nodeKindsOf))

// ─── Fidelity F0 contract names (frozen, type-only) ─────────────────────
//
// Frozen by plan item A-02 (`editor-fidelity-foundations.md` F0). Nothing in
// the runtime reads these yet: each later slice (F1 sections, F5a anchors,
// F6 mounts, SI-R2 patterns) implements its name as a zod schema whose
// inferred type must stay assignable both ways to the one frozen here, and
// the executable examples in `contracts/fidelity.test.ts` pin the numbers.
// Absent fields keep today's meaning: none of these adds a default.

/** A plan-or-surface 2-vector in metres. */
export type FidelityV2 = readonly [number, number]

export type SectionFamily = 'I' | 'C' | 'L' | 'T' | 'Z' | 'rect-tube'

/** One section (F1). Metres; section x = across, y = up. */
export type SectionProfile =
  | { kind: 'rectangle'; width: number; depth: number; corner?: number }
  | { kind: 'round'; radius: number; wall?: number }
  | { kind: 'oval'; width: number; depth: number }
  | {
      kind: 'section'
      family: SectionFamily
      width: number
      depth: number
      web: number
      flange: number
    }
  | { kind: 'polygon'; outer: FidelityV2[]; holes?: FidelityV2[][] }
  | { kind: 'ref'; id: string; v: number; scale?: FidelityV2 }

/** A section with its geometry inline: what a `ref` resolves to. */
export type ResolvedSectionProfile = Exclude<SectionProfile, { kind: 'ref' }>
