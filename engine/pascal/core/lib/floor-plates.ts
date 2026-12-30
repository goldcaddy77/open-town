// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ZoneNode } from '../schema/nodes/zone'
import { type TopologyRoom } from './room-topology-index'

export type PlateRoom = TopologyRoom & { zone: ZoneNode }
