import { expect, test } from "bun:test";
import * as THREE from "three";
import { createLampGlow, lampHeadsOf } from "../src/render/lamp-glow";

const renderer = {
  getDrawingBufferSize: (v: THREE.Vector2) => v.set(390, 844),
} as unknown as THREE.WebGLRenderer;
const source = (...heads: THREE.Vector3[]) => {
  const object = new THREE.Group();
  object.userData.lampHeads = heads;
  return { object };
};
const lamp = (x: number) => new THREE.Vector3(x, 7, 0);

test("the lamps listed by the records are the only ones lit, in one batch of points", () => {
  const scene = new THREE.Scene();
  const glow = createLampGlow(scene, renderer);
  const a = source(lamp(0), lamp(10));
  const b = source(lamp(20));
  // A source that lists nothing (a bench layer, a group with no list at all) adds no lamp.
  expect(glow.sync([a, b, { object: new THREE.Group() }, source()])).toBe(true);
  expect(glow.count()).toBe(3);
  const batches = scene.children.flatMap((c) => c.children).filter((c) => (c as THREE.Points).isPoints);
  expect(batches).toHaveLength(1);
  expect((batches[0] as THREE.Points).geometry.getAttribute("position").count).toBe(3);
});

test("the same lamps asked again leave the batch alone, and a changed set draws a new one", () => {
  const scene = new THREE.Scene();
  const glow = createLampGlow(scene, renderer);
  const a = source(lamp(0));
  glow.sync([a]);
  const first = scene.children[0];
  expect(glow.sync([a])).toBe(false);
  expect(scene.children[0]).toBe(first);
  expect(glow.sync([a, source(lamp(5))])).toBe(true);
  expect(scene.children).toHaveLength(1);
  expect(scene.children[0]).not.toBe(first);
  // No lamp left: nothing stays in the scene.
  expect(glow.sync([source()])).toBe(true);
  expect(scene.children).toHaveLength(0);
});

test("the halo size is the drawing height in metres, not in the units their code was written in", () => {
  const scene = new THREE.Scene();
  const glow = createLampGlow(scene, renderer);
  glow.sync([source(lamp(0))]);
  glow.beforeDraw(new THREE.PerspectiveCamera());
  const points = scene.children[0]!.children.find((c) => (c as THREE.Points).isPoints) as THREE.Points;
  const height = (points.material as THREE.ShaderMaterial).uniforms.height!.value as number;
  expect(height).toBeCloseTo(844 / 3.28084, 3);
  glow.dispose();
  expect(scene.children).toHaveLength(0);
});

test("lampHeadsOf reads nothing from a source with no list", () => {
  expect(lampHeadsOf([{ object: new THREE.Group() }])).toEqual([]);
});
