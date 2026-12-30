// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BaseNode, nodeType, objectId } from '../base'
import { projectStructuralParent, structuralConstruction, structuralFields } from '../element-construction'
import { GeometryScriptSource } from '../geometry-source'
import { PlanBinding, SurfaceBinding } from '../intent'
import { MaterialSchema } from '../material'
import { ProfileSet } from '../profile'
import { default as dedent } from 'dedent'
import { z } from 'zod'

export const ColumnStyle = z.enum([
  'plain',
  'faceted',
  'fluted',
  'lathe-turned',
  'dravidian-carved',
  'cluster',
])

export const ColumnCrossSection = z.enum([
  'round',
  'square',
  'rectangular',
  'octagonal',
  'sixteen-sided',
])

export const ColumnShaftProfile = z.enum(['straight', 'tapered', 'bulged', 'baluster', 'hourglass'])

export const ColumnShaftDetail = z.enum(['none', 'fluted', 'spiral', 'panelled', 'lathe-turned'])

export const ColumnPanelShape = z.enum(['rectangle', 'arched', 'diamond'])

export const ColumnBaseStyle = z.enum([
  'none',
  'simple-square',
  'round-rings',
  'square-plinth',
  'stepped-square',
  'lotus',
  'ribbed-lotus',
  'panelled-pedestal',
])

export const ColumnCapitalStyle = z.enum([
  'none',
  'simple',
  'simple-slab',
  'rounded',
  'stepped',
  'doric',
  'volute',
  'ionic-volute',
  'leaf-carved',
  'corinthian-leaf',
  'south-indian-bracket',
  'wood-bracket',
])

export const ColumnRingPlacement = z.enum(['ends', 'even', 'top', 'bottom'])

export const ColumnCarvingPlacement = z.enum(['shaft', 'base', 'capital', 'all'])

/**
 * What a framing post (`role: 'post'`) stands on: straight on the floor, a steel post base
 * holding it off the concrete, or a concrete pier above the floor or the grade.
 */
export const ColumnPostBase = z.enum(['none', 'post-base', 'pier'])

export const ColumnSupportStyle = z.enum([
  'vertical',
  'a-frame',
  'y-frame',
  'v-frame',
  'x-brace',
  'k-brace',
  'single-strut',
  'tripod',
  'trestle',
  'portal-frame',
  'box-frame',
])

export type ColumnStyle = z.infer<typeof ColumnStyle>

export type ColumnCrossSection = z.infer<typeof ColumnCrossSection>

export type ColumnShaftProfile = z.infer<typeof ColumnShaftProfile>

export type ColumnShaftDetail = z.infer<typeof ColumnShaftDetail>

export type ColumnPanelShape = z.infer<typeof ColumnPanelShape>

export type ColumnBaseStyle = z.infer<typeof ColumnBaseStyle>

export type ColumnCapitalStyle = z.infer<typeof ColumnCapitalStyle>

export type ColumnRingPlacement = z.infer<typeof ColumnRingPlacement>

export type ColumnCarvingPlacement = z.infer<typeof ColumnCarvingPlacement>

export type ColumnSupportStyle = z.infer<typeof ColumnSupportStyle>

export type ColumnPostBase = z.infer<typeof ColumnPostBase>

export const LegacyColumnNode = BaseNode.extend({
  id: objectId('column'),
  surfaceBinding: SurfaceBinding.optional(),
  surfaceRotation: z.number().finite().optional(),
  type: nodeType('column'),
  children: z.array(z.string()).default([]),
  position: z.tuple([z.number(), z.number(), z.number()]).default([0, 0, 0]),
  rotation: z.number().default(0),
  planBinding: PlanBinding.optional(),
  // Persisted slab-support host — see ItemNode.supportSlabId for the rules.
  supportSlabId: z.string().optional(),
  source: GeometryScriptSource.optional().describe(
    'Stored scripted geometry; its bounds determine height, width and depth.',
  ),
  style: ColumnStyle.default('plain'),
  crossSection: ColumnCrossSection.default('round'),
  height: z.number().positive().default(2.5),
  radius: z.number().positive().default(0.22),
  width: z.number().positive().default(0.44),
  depth: z.number().positive().default(0.44),
  edgeSoftness: z.number().min(0).max(0.12).default(0.025),
  baseHeight: z.number().min(0).default(0.18),
  capitalHeight: z.number().min(0).default(0.18),
  shaftProfile: ColumnShaftProfile.default('straight'),
  shaftTaper: z.number().min(0).max(0.85).default(0),
  shaftBulge: z.number().min(-0.5).max(0.8).default(0),
  shaftStartScale: z.number().min(0.2).max(2).default(0.72),
  shaftEndScale: z.number().min(0.2).max(2).default(0.72),
  shaftSegmentCount: z.number().int().min(1).max(64).default(24),
  shaftTwistStep: z.number().min(-90).max(90).default(0),
  shaftCornerRadius: z.number().min(0).max(0.3).default(0.035),
  shaftDetail: ColumnShaftDetail.default('none'),
  baseStyle: ColumnBaseStyle.default('round-rings'),
  baseWidthScale: z.number().min(0.4).max(3).default(1.24),
  baseDepthScale: z.number().min(0.4).max(3).default(1.24),
  baseTierCount: z.number().int().min(1).max(8).default(3),
  baseStepSpread: z.number().min(0).max(1).default(0.42),
  basePlinthHeightRatio: z.number().min(0.2).max(0.7).default(0.44),
  baseRoundBandScale: z.number().min(0.5).max(1.2).default(0.92),
  baseNeckScale: z.number().min(0.35).max(1).default(0.72),
  baseRoundBandCount: z.number().int().min(0).max(16).default(3),
  baseRibCount: z.number().int().min(0).max(48).default(0),
  baseCarvingLevel: z.number().int().min(0).max(4).default(0),
  basePanelInset: z.number().min(0).max(0.1).default(0.02),
  capitalStyle: ColumnCapitalStyle.default('simple'),
  capitalWidthScale: z.number().min(0.4).max(3).default(1.46),
  capitalDepthScale: z.number().min(0.4).max(3).default(1.46),
  capitalTierCount: z.number().int().min(1).max(8).default(3),
  capitalStepSpread: z.number().min(0).max(1).default(0.42),
  capitalBandCount: z.number().int().min(0).max(16).default(2),
  voluteSize: z.number().min(0.02).max(0.3).default(0.08),
  voluteCount: z.number().int().min(0).max(8).default(4),
  leafCount: z.number().int().min(0).max(48).default(18),
  leafRows: z.number().int().min(0).max(4).default(2),
  bracketDepth: z.number().min(0).max(1.5).default(0.35),
  bracketTierCount: z.number().int().min(0).max(8).default(3),
  pendantCount: z.number().int().min(0).max(16).default(0),
  capitalCarvingLevel: z.number().int().min(0).max(4).default(0),
  ringCount: z.number().int().min(0).max(16).default(0),
  ringPlacement: ColumnRingPlacement.default('ends'),
  ringThickness: z.number().min(0.01).max(0.14).default(0.055),
  ringSpread: z.number().min(0.04).max(0.45).default(0.16),
  fluteCount: z.number().int().min(0).max(32).default(0),
  fluteDepth: z.number().min(0.005).max(0.08).default(0.02),
  fluteWidth: z.number().min(0.005).max(0.1).default(0.02),
  spiralTwist: z.number().min(-3).max(3).default(0),
  spiralRibCount: z.number().int().min(0).max(32).default(0),
  panelCount: z.number().int().min(0).max(24).default(0),
  panelInsetDepth: z.number().min(0).max(0.1).default(0.02),
  panelShape: ColumnPanelShape.default('rectangle'),
  latheRingCount: z.number().int().min(0).max(32).default(0),
  latheRingSpacing: ColumnRingPlacement.default('ends'),
  carvingLevel: z.number().int().min(0).max(4).default(0),
  carvingPlacement: ColumnCarvingPlacement.default('capital'),
  lowerBandEnabled: z.boolean().default(false),
  lowerBandHeight: z.number().min(0).max(1).default(0.24),
  lowerBandCarvingLevel: z.number().int().min(0).max(4).default(0),
  dentilCount: z.number().int().min(0).max(48).default(0),
  beadCount: z.number().int().min(0).max(64).default(0),
  supportStyle: ColumnSupportStyle.default('vertical'),
  braceWidth: z.number().positive().default(0.16),
  braceDepth: z.number().positive().default(0.16),
  braceBottomSpread: z.number().min(0.2).default(1.2),
  braceTopSpread: z.number().min(0).default(0.12),
  bracePlateEnabled: z.boolean().default(true),
  // A declaration consumed by the selected shared support checker; old columns stay unchanged.
  // 'post' marks a framing post (core `createFramingPost`): a square sawn post under a beam.
  role: z.enum(['ornament', 'post']).optional(),
  // A framing post's base, drawn by the base fields (`framingPostBasePatch` sets both).
  postBase: ColumnPostBase.optional(),
  material: MaterialSchema.optional(),
  materialPreset: z.string().optional(),
  // Unified paint-slot refs (`scene:`/`library:` MaterialRef per slot id),
  // matching the slot model items/slab/shelf use. Absent = declared default.
  slots: z.record(z.string(), z.string()).optional(),
}).describe(dedent`
  Column node - used to represent structural or decorative pillars/columns.
  - style: visual approach such as plain, lathe-turned, carved, or cluster
  - crossSection: plan shape used by the procedural renderer
  - height/radius/width/depth: primary dimensions in meters
  - edgeSoftness: bevel radius for square/plinth/block edges
  - shaftProfile/shaftDetail: profile and surface treatment of the shaft
  - shaftTwistStep: per-segment shaft rotation in degrees
  - shaftCornerRadius: rounded-corner radius for square/rectangular shaft cross-sections
  - baseStyle/capitalStyle: procedural base and top treatment with tier/detail controls
  - baseHeight/capitalHeight: bottom and top block proportions
  - ring/flute/spiral/panel/lathe/carving fields: procedural detail controls
  - supportStyle/brace fields: vertical column or procedural support assembly
  - role: 'post' for a framing post (a square sawn post carrying a beam), 'ornament' for decoration
  - postBase: a framing post's base: none, a steel post base, or a concrete pier
`)

export const ColumnNode = BaseNode.extend({
  ...structuralFields('column'),
  section: ProfileSet.optional(),
  ...LegacyColumnNode.shape,
})
  .overwrite(projectStructuralParent)
  .describe(LegacyColumnNode.description!)

export const ColumnConstruction = structuralConstruction('column', ColumnNode)

export type ColumnNode = z.infer<typeof ColumnNode>
