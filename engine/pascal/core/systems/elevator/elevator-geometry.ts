// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ElevatorDoorPanelStyle, ElevatorNode, ElevatorShaftStyle } from '../../schema/nodes/elevator'

const DEFAULT_ELEVATOR_SHAFT_WALL_THICKNESS = 0.09

export const ELEVATOR_MIN_CAB_DIMENSION = 0.8

export const ELEVATOR_MIN_CAB_HEIGHT = 1.8

export const ELEVATOR_MIN_WALL_THICKNESS = 0.04

export function getResolvedElevatorDoorPanelStyle(
  doorPanelStyle: ElevatorNode['doorPanelStyle'] | undefined,
): ElevatorDoorPanelStyle {
  return doorPanelStyle ?? 'glass-frame'
}

export function getResolvedElevatorShaftStyle(
  shaftStyle: ElevatorNode['shaftStyle'] | undefined,
): ElevatorShaftStyle {
  return shaftStyle ?? 'solid'
}

export function getElevatorCabWidth(node: ElevatorNode) {
  return Math.max(node.width, ELEVATOR_MIN_CAB_DIMENSION)
}

export function getElevatorCabDepth(node: ElevatorNode) {
  return Math.max(node.depth, ELEVATOR_MIN_CAB_DIMENSION)
}

export function getElevatorShaftWallThickness(node: ElevatorNode) {
  return Math.max(
    node.shaftWallThickness ?? DEFAULT_ELEVATOR_SHAFT_WALL_THICKNESS,
    ELEVATOR_MIN_WALL_THICKNESS,
  )
}

export function getElevatorShaftWidth(node: ElevatorNode, cabWidth = getElevatorCabWidth(node)) {
  return Math.max(node.shaftWidth ?? cabWidth, cabWidth, ELEVATOR_MIN_CAB_DIMENSION)
}

export function getElevatorShaftDepth(node: ElevatorNode, cabDepth = getElevatorCabDepth(node)) {
  return Math.max(node.shaftDepth ?? cabDepth, cabDepth, ELEVATOR_MIN_CAB_DIMENSION)
}

/** Shared effective dimensions keep legacy scenes readable without rewriting stored data. */
export function resolveElevatorDimensions(node: ElevatorNode) {
  const width = getElevatorCabWidth(node)
  const depth = getElevatorCabDepth(node)
  const cabHeight = Math.max(node.cabHeight, ELEVATOR_MIN_CAB_HEIGHT)
  const shaftWidth = getElevatorShaftWidth(node, width)
  const shaftDepth = getElevatorShaftDepth(node, depth)
  return {
    width,
    depth,
    cabHeight,
    shaftWidth,
    shaftDepth,
    shaftWallThickness: getElevatorShaftWallThickness(node),
    doorWidth: Math.min(Math.max(node.doorWidth, 0.45), width - 0.18, shaftWidth - 0.18),
    doorHeight: Math.min(Math.max(node.doorHeight, 1.2), cabHeight - 0.1),
  }
}
