// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type FreeElementClass } from '../schema/element-class-names'
import { AnyNode } from '../schema/types'

export type BuiltInKind = Exclude<AnyNode['type'], FreeElementClass>
