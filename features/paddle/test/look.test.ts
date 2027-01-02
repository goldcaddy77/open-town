// The canoe's paddle stands in the water beside the hull, never down through its floor, at every point of the stroke.
import { expect, test } from "bun:test";
import { THREE } from "@opentown/engine";
import { BOATS } from "../src/boats";
import { buildBoatLook } from "../src/look";

/** The hull's top is this high above the water (the same as `FREEBOARD_M` in the look). */
const DECK_M = 0.22;

test("the canoe paddle crosses deck height outside the hull's edge, at every phase of the stroke", () => {
  const look = buildBoatLook("canoe");
  const { lengthM, beamM } = BOATS.canoe;
  const half = lengthM / 2;
  for (const phase of [0, 0.25, 0.5, 0.62, 0.75, 0.9]) {
    look.pose(phase, 0);
    look.group.updateMatrixWorld(true);
    const swing = look.group.children[2] as THREE.Group;
    const shaft = (swing.children[0] as THREE.Group).children[0] as THREE.Mesh;
    const length = (shaft.geometry as THREE.CylinderGeometry).parameters.height;
    const top = new THREE.Vector3(0, length / 2, 0).applyMatrix4(shaft.matrixWorld);
    const bottom = new THREE.Vector3(0, -length / 2, 0).applyMatrix4(shaft.matrixWorld);
    const t = (top.y - DECK_M) / (top.y - bottom.y);
    const cross = top.clone().lerp(bottom, t);
    const edge = (beamM / 2) * (1 - (cross.z / half) ** 2) ** 0.6;
    expect(top.y).toBeGreaterThan(DECK_M);
    expect(bottom.y).toBeLessThan(0);
    expect(Math.abs(cross.x)).toBeGreaterThan(edge + 0.02);
  }
  look.dispose();
});
