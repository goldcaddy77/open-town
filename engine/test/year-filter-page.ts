// Browser page for the year-filter test: two buildings and a ground plane, drawn with the engine's own chunk
// materials. One building is born after the year shown, the other was demolished before it.
import * as THREE from "three";
import { crownTexture } from "../src/recipes/crown-sheet";
import { LAYER_COUNT, rgbaAtlas, rgbaLayer } from "../src/render/atlas";
import { chunkDepthMaterial, chunkGeometry, chunkMaterial } from "../src/render/chunk-mesh";
import { sharedUniforms } from "../src/render/shared";
import { createTimeTextures, packVersions } from "../src/render/time-texture";

const W = 200;
const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true });
renderer.setSize(W, W);
renderer.shadowMap.enabled = true;
document.body.style.margin = "0";
document.body.append(renderer.domElement);

// Version 0 stands from seq 10 on (born later); version 1 stood until seq 5 (demolished earlier).
const versions = [
  {
    born: 10,
    died: 0xffffffff,
    wave: 0,
    flags: 0,
    tint: [255, 0, 0, 255] as [number, number, number, number],
  },
  { born: 0, died: 5, wave: 0, flags: 0, tint: [0, 0, 255, 255] as [number, number, number, number] },
];
const { time, color } = createTimeTextures(packVersions(versions));
const facades = rgbaAtlas(
  Array.from({ length: LAYER_COUNT }, () => rgbaLayer(new Uint8Array(4).fill(255), 1, 1)),
);

/** A 6 m cube centred at x, as 12 triangles all pointing at version `v`. */
function cube(x: number, v: number): THREE.Mesh {
  const box = new THREE.BoxGeometry(6, 6, 6).toNonIndexed();
  const n = box.getAttribute("position").count;
  const geo = chunkGeometry({
    position: box.getAttribute("position").array as Float32Array,
    uv: box.getAttribute("uv").array as Float32Array,
    aVersionIdx: new Uint32Array(n).fill(v),
    aLayer: new Uint32Array(n).fill(0),
    aShade: new Float32Array(n).fill(1),
  });
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    chunkMaterial({
      time,
      color,
      facades,
      crowns: { texture: crownTexture(false), lowPower: false },
      shared: sharedUniforms,
    }),
  );
  mesh.customDepthMaterial = chunkDepthMaterial({ time, seq: sharedUniforms.seq, era: sharedUniforms.era });
  mesh.castShadow = true;
  mesh.position.set(x, 3, 0);
  return mesh;
}

const scene = new THREE.Scene();
scene.background = new THREE.Color("#ffffff");
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 60),
  new THREE.MeshLambertMaterial({ color: "#cccccc" }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground, cube(-10, 0), cube(10, 1));
const sun = new THREE.DirectionalLight("#ffffff", 3);
sun.position.set(0, 20, -20);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 100 });
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, new THREE.AmbientLight("#ffffff", 0.5));
// Straight down with +z at the bottom of the picture; the sun leans toward +z, so a shadow falls beside its building.
const camera = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 200);
camera.position.set(0, 80, 0);
camera.up.set(0, 0, -1);
camera.lookAt(0, 0, 0);

(window as unknown as { show(seq: number): void }).show = (seq) => {
  sharedUniforms.seq.value = seq;
  renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera);
};
(window as unknown as { ready: boolean }).ready = true;
