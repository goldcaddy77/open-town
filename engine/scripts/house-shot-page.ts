// The page house-shot.ts draws in: the town's own model reader and materials, one house, plain ground and daylight.
import { bytesOfBase64, type HouseModel, type HouseModelClaim } from "@opentown/contracts";
import * as THREE from "three";
import { buildModels, readModel } from "../src/house/model";

interface Shot {
  eye: [number, number, number];
  look: [number, number, number];
  fov: number;
  w: number;
  h: number;
}

async function drawHouse(claim: HouseModelClaim, shots: Shot[]): Promise<string[]> {
  // Stood on the origin facing south, which is +z on the screen, so the model's frame is the world's.
  const spec = {
    ...claim,
    at: [0, 0],
    front_bearing_deg: 180,
    mesh: { url: "", sha256: "0".repeat(64), bytes: 0 },
  } as unknown as HouseModel;
  const model = await readModel(spec, bytesOfBase64(claim.glb).buffer);
  const frame = { toLocal: () => [0, 0] } as never;
  const { object } = buildModels([{ owner: 0, model, ground: 0 }], frame);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#bcd3e6");
  scene.add(object);
  const ground = new THREE.Shape([
    new THREE.Vector2(-120, -120),
    new THREE.Vector2(120, -120),
    new THREE.Vector2(120, 120),
    new THREE.Vector2(-120, 120),
  ]);
  if (claim.drive) {
    // The page opens its ground over a drive that runs down to a garage.
    const { x, z } = claim.drive;
    ground.holes.push(
      new THREE.Path([
        new THREE.Vector2(x[0], -z[0]),
        new THREE.Vector2(x[1], -z[0]),
        new THREE.Vector2(x[1], -z[1]),
        new THREE.Vector2(x[0], -z[1]),
      ]),
    );
  }
  const lawn = new THREE.Mesh(
    new THREE.ShapeGeometry(ground),
    new THREE.MeshStandardMaterial({ color: "#86a062", roughness: 1 }),
  );
  lawn.rotation.x = -Math.PI / 2;
  lawn.receiveShadow = true;
  scene.add(lawn);
  scene.add(new THREE.HemisphereLight("#dfeaf5", "#8a8f78", 1.5));
  const sun = new THREE.DirectionalLight("#fff3dd", 2.4);
  sun.position.set(18, 30, 26);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 90 });
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  return shots.map((s) => {
    renderer.setSize(s.w, s.h);
    const camera = new THREE.PerspectiveCamera(s.fov, s.w / s.h, 0.1, 400);
    camera.position.set(...s.eye);
    camera.lookAt(...s.look);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL("image/png");
  });
}
Object.assign(window, { drawHouse });
