// `/scenes/<name>`: one scene of the scene book, drawn from the static release made by
// scripts/make-scenes.ts. `?camera=` picks ortho-front (straight on, the default), three-quarter or walk-eye.
import type { House } from "@opentown/contracts";
import { houseGroups, type SceneCamera, THREE } from "@opentown/engine";

interface SceneFile {
  name: string;
  title: string;
  houses: {
    id: string;
    box: { width_m: number; depth_m: number; height_m: number };
    placed: { at: [number, number]; yaw_deg: number };
    house: House;
  }[];
  cameras: SceneCamera[];
  snapshot: { bounds: { min: [number, number, number]; max: [number, number, number] } };
}

/** One colour per kind of part, so every part reads on a straight-on elevation. */
const KIND_COLOURS: Record<string, string> = {
  wall: "#e4dccb",
  roof: "#6b5f58",
  window: "#4f7391",
  door: "#7a3e2e",
  garage_door: "#a9a79e",
  porch: "#c9b28a",
  deck: "#b89a72",
  steps: "#9d9a93",
  bay: "#d6cbb4",
  overhang: "#cfc3ab",
  cross_gable: "#5d524c",
  dormer: "#d0c3a8",
  gable: "#d0c3a8",
  chimney: "#9a5b49",
  vent: "#7d7d7d",
  light: "#f2d675",
  number_plate: "#2e4a7a",
  fixture: "#6f8a62",
};
const FALLBACK_COLOUR = "#b0aaa0";

function sky(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#5f98d0");
  grad.addColorStop(1, "#eaf1f7");
  g.fillStyle = grad;
  g.fillRect(0, 0, 1, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A 1 m grid with light grain, so the ground reads as a surface and not a flat fill. */
function groundTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#b9c4a8";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) {
    const v = 150 + ((i * 7919) % 70);
    g.fillStyle = `rgb(${v},${v + 14},${v - 20})`;
    // The upper bits shift each pass, so all 3000 dots land on different spots of the tile.
    g.fillRect((i * 131 + (i >> 8) * 37) % 256, (i * 197 + (i >> 8) * 73) % 256, 2, 2);
  }
  g.strokeStyle = "#9fab8e";
  g.strokeRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(400, 400);
  t.anisotropy = 8;
  return t;
}

export async function openScene(name: string, cameraName: string | null): Promise<void> {
  const res = await fetch(`${location.origin}/scenes/${encodeURIComponent(name)}/scene.json`);
  // A static host answers an unknown path with the page itself, so look at what came back.
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json"))
    throw new Error(`There is no scene called ${name}.`);
  const scene: SceneFile = await res.json();
  const cam = scene.cameras.find((c) => c.name === cameraName) ?? scene.cameras[0]!;

  const canvas = document.createElement("canvas");
  canvas.id = "scene-book";
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%";
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  document.body.replaceChildren(canvas);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.title = scene.title;
  const three = new THREE.Scene();
  three.background = sky();
  const { min, max } = scene.snapshot.bounds;
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  const span = Math.max(max[0] - min[0], max[2] - min[2]);
  // Haze only on a perspective view, and only beyond the scene, so an elevation stays clear.
  if (!cam.ortho_height_m) {
    const camDist = Math.hypot(cam.position[0] - cx, cam.position[2] - cz);
    const near = camDist + span * 0.6;
    three.fog = new THREE.Fog("#eaf1f7", near, near + 185);
  }
  three.add(new THREE.HemisphereLight("#ffffff", "#8a8a80", 2.2));
  const sun = new THREE.DirectionalLight("#ffffff", 1.5);
  sun.position.set(cx - 20, 40, cz + 30);
  sun.target.position.set(cx, 0, cz);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  const half = Math.max(25, span * 0.75);
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 150 });
  three.add(sun, sun.target);
  // Below the lowest part, so a garage door under the first floor is never buried.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ map: groundTexture() }),
  );
  ground.receiveShadow = true;
  ground.position.y = Math.min(0, scene.snapshot.bounds.min[1]) - 0.01;
  three.add(ground);

  for (const h of scene.houses) {
    for (const { kind, tris } of houseGroups(h.house, h.box, h.placed)) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tris.flat()), 3));
      g.computeVertexNormals();
      const color = KIND_COLOURS[kind] ?? FALLBACK_COLOUR;
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color }));
      mesh.castShadow = mesh.receiveShadow = true;
      three.add(mesh);
    }
  }

  const aspect = innerWidth / innerHeight;
  let camera: THREE.Camera;
  if (cam.ortho_height_m) {
    // Never crop: tall enough for the height, and wide enough for the width at this aspect.
    const h = Math.max(cam.ortho_height_m, (cam.ortho_width_m ?? 0) / aspect);
    camera = new THREE.OrthographicCamera(-(h * aspect) / 2, (h * aspect) / 2, h / 2, -h / 2, 0.1, 500);
  } else camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 500);
  camera.position.set(...cam.position);
  camera.lookAt(...cam.target);
  renderer.render(three, camera);
  window.__opentown = { ready: true };
}
