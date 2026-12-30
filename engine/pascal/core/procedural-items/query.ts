// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AnyNode } from '../schema/types'
import { ProceduralItemNode } from './node'

export type QueryNodes = Readonly<Record<string, AnyNode | ProceduralItemNode>>
