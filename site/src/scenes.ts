// `/scenes/<name>`: one scene of the scene book, drawn from the static release made by
// scripts/make-scenes.ts. `?camera=` picks ortho-front (straight on, the default), three-quarter or walk-eye.
import type { House } from "@opentown/contracts";
import { houseTriangles, type SceneCamera, THREE } from "@opentown/engine";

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
}

export async function openScene(name: string, cameraName: string | null): Promise<void> {
  const res = await fetch(`${location.origin}/scenes/${encodeURIComponent(name)}/scene.json`);
  if (!res.ok) throw new Error(`There is no scene called ${name}.`);
  const scene: SceneFile = await res.json();
  const cam = scene.cameras.find((c) => c.name === cameraName) ?? scene.cameras[0]!;

  const canvas = document.createElement("canvas");
  canvas.id = "scene-book";
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%";
  document.body.replaceChildren(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(innerWidth, innerHeight, false);
  const three = new THREE.Scene();
  three.background = new THREE.Color("#d8e6f2");
  three.add(new THREE.HemisphereLight("#ffffff", "#8a8a80", 2.2));
  const sun = new THREE.DirectionalLight("#ffffff", 1.5);
  sun.position.set(-20, 40, -30);
  three.add(sun);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: "#b9c4a8" }),
  );
  ground.position.y = -0.7;
  three.add(ground);

  for (const h of scene.houses) {
    const pos = new Float32Array(houseTriangles(h.house, h.box, h.placed).flat());
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    three.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: "#e4dccb", side: THREE.DoubleSide })));
  }

  const aspect = innerWidth / innerHeight;
  const camera = cam.ortho_height_m
    ? new THREE.OrthographicCamera(
        (-cam.ortho_height_m * aspect) / 2,
        (cam.ortho_height_m * aspect) / 2,
        cam.ortho_height_m / 2,
        -cam.ortho_height_m / 2,
        0.1,
        500,
      )
    : new THREE.PerspectiveCamera(50, aspect, 0.1, 500);
  camera.position.set(...cam.position);
  camera.lookAt(...cam.target);
  renderer.render(three, camera);
  window.__opentown = { ready: true };
}
