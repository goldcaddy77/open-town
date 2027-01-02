// Where a walker stands to see a thing a link names: in front of it, looking at it.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { spotBefore } from "../src/view-report";

const box = new THREE.Box3(new THREE.Vector3(10, 0, -22), new THREE.Vector3(20, 6, -18)); // e 10..20, n 18..22
const flat = () => 0;

test("the walker stands on the road side of the box and looks straight at its middle", () => {
  const s = spotBefore(box, { e: 15, n: 0 }, flat, 60);
  expect(s.position.e).toBeCloseTo(15, 3);
  expect(s.position.n).toBeLessThan(18 - 5);
  expect(s.position.u).toBeCloseTo(1.6, 3);
  expect(s.yaw_deg).toBeCloseTo(0, 3);
  // Tilted down a little, so the building sits in the upper part of the screen, clear of the card.
  expect(s.pitch_deg).toBeLessThan(0);
});

test("with no road the walker stands south of the box, and the camera keeps its lens", () => {
  const s = spotBefore(box, null, flat, 47);
  expect(s.position.e).toBeCloseTo(15, 3);
  expect(s.position.n).toBeLessThan(18);
  expect(s.vfov_deg).toBe(47);
  expect(s.yaw_deg).toBeCloseTo(0, 3);
});

test("the whole front fits between the top of the screen and the card, low or tall, wide or narrow, on a slope or not", () => {
  // An upright phone's card starts a little above the middle of the screen.
  const [aspect, cardTop] = [390 / 640, 0.52];
  for (const [w, d, h] of [
    [10, 4, 6],
    [9, 12, 11],
    [30, 14, 9],
    [6, 6, 3],
    [14, 14, 22],
  ] as const)
    for (const road of [null, { e: 3, n: -14 }, { e: 20, n: -9 }])
      for (const rise of [-3, 0, 3]) {
        const b = new THREE.Box3(new THREE.Vector3(-w / 2, 0, -d / 2), new THREE.Vector3(w / 2, h, d / 2));
        const s = spotBefore(b, road, () => rise, 62, { aspect });
        const cam = new THREE.PerspectiveCamera(62, aspect, 0.1, 1000);
        const [yaw, pitch] = [(s.yaw_deg * Math.PI) / 180, (s.pitch_deg * Math.PI) / 180];
        cam.position.set(s.position.e, s.position.u, -s.position.n);
        cam.rotation.set(pitch, -yaw, 0, "YXZ");
        cam.updateMatrixWorld();
        for (const x of [b.min.x, b.max.x])
          for (const y of [b.min.y, b.max.y])
            for (const z of [b.min.z, b.max.z]) {
              const p = new THREE.Vector3(x, y, z).project(cam);
              const [across, down] = [(p.x + 1) / 2, (1 - p.y) / 2];
              expect(across).toBeGreaterThan(0);
              expect(across).toBeLessThan(1);
              expect(down).toBeGreaterThan(0);
              expect(down).toBeLessThan(cardTop);
            }
      }
});
