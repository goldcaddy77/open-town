// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { z } from 'zod'

// Vendor-neutral visual presets. Picking one writes the four `panelWidth`,
// `panelHeight`, `frameThickness`, `frameDepth` fields onto a SolarPanelNode.
// Manually editing any of those four fields clears the preset back to undefined
// ("Custom") so the schema's `panelTypePreset` always matches the dims.

export const SolarPanelPresetKey = z.enum([
  'residential',
  'residential-large',
  'compact',
  'frameless',
])

export type SolarPanelPresetKey = z.infer<typeof SolarPanelPresetKey>
