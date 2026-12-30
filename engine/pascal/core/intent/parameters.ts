// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AssemblyPartSpec, ElementTypeNode, ParamValue, PlacementRow, type ElementLike } from '../schema/nodes/element'

type Params = Record<string, ParamValue>

const defaults = (type?: ElementTypeNode): Params =>
  Object.fromEntries(type?.paramSchema.map((p) => [p.id, p.default]) ?? [])

/** Type defaults, type, node and row overrides, in that order. */
export function rowParams(
  type: ElementTypeNode | undefined,
  node: ElementLike,
  row: PlacementRow | undefined,
): Params {
  return { ...defaults(type), ...type?.params, ...node.params, ...row?.paramOverrides }
}

/** A composite part's parameters: its type, the bindings it reads from the row, its overrides. */
export function partParams(
  base: Params,
  part: AssemblyPartSpec,
  partType: ElementTypeNode | undefined,
  row: PlacementRow | undefined,
): Params {
  const bindings = Object.fromEntries(
    Object.entries(part.paramBindings ?? {}).flatMap(([key, source]) =>
      source in base ? [[key, base[source]!]] : [],
    ),
  )
  return {
    ...defaults(partType),
    ...partType?.params,
    ...bindings,
    ...row?.partOverrides?.[part.partId]?.paramOverrides,
  }
}
