// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WindowNode } from '../../../core/schema/nodes/window'
import { applyWorldScaleBoxUVs } from '../../lib/box-uv'
import { BoxGeometry, Group, Material, Matrix4, Mesh, Object3D, Vector3 } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/** Measure the closed unit in its own coordinates, including a surface-mounted roller box. */
export function getWindowRollerCurtainZ(mesh: Object3D, exterior: number): number {
  mesh.updateWorldMatrix(true, true)
  const toWindow = mesh.matrixWorld.clone().invert()
  const transform = new Matrix4()
  const vertex = new Vector3()
  let extent = 0
  mesh.traverse((part) => {
    if (
      !(part instanceof Mesh) ||
      part === mesh ||
      (!['frame', 'glass', 'hardware'].includes(part.userData.slotId) &&
        part.name !== 'window-roller-box')
    )
      return
    transform.multiplyMatrices(toWindow, part.matrixWorld)
    const position = part.geometry.getAttribute('position')
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(transform)
      extent = Math.max(extent, vertex.z * exterior)
    }
  })
  return exterior * (extent + 0.015)
}

/** Width and height are unbounded in saved scenes; past this count the slats widen instead. */
const WINDOW_ROLLER_MAX_SLATS = 128

export function buildWindowRollerCurtain(
  node: WindowNode,
  material: Material | Material[],
  z: number,
  open: number,
): Group {
  const curtain = new Group()
  curtain.name = 'window-roller-curtain'
  curtain.position.z = z
  const width = node.width - (node.rollerShutter === 'concealed' ? 2 * 0.025 : 0)
  const pitch = Math.max(0.04, node.height / WINDOW_ROLLER_MAX_SLATS)
  const slatHeight = pitch * 0.9
  const slatCount = Math.min(
    WINDOW_ROLLER_MAX_SLATS,
    Math.floor(((1 - open) * node.height) / pitch),
  )
  if (!(slatCount > 0)) return curtain
  const slats: BoxGeometry[] = []
  for (let i = 0; i < slatCount; i++) {
    const slat = new BoxGeometry(width, slatHeight, 0.01)
    applyWorldScaleBoxUVs(slat, width, slatHeight, 0.01)
    slat.translate(0, node.height / 2 - i * pitch - slatHeight / 2, 0)
    slats.push(slat)
  }
  const geometry = mergeGeometries(slats)!
  for (const slat of slats) slat.dispose()
  const panel = new Mesh(geometry, material)
  panel.userData.slotId = 'shutters'
  curtain.add(panel)
  return curtain
}
