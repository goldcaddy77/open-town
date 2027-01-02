// The car, drawn as one plain shape made here in code: a body, a cabin and four wheels. Open Cambridge's car bodies
// are 3D models, which this project does not carry; this stands in for them until a person says otherwise.
// The nose points to -z (north) at a yaw of 0, like the camera.
import { THREE } from "@opentown/engine";

/** Length, width and height of the body, metres. */
export const BODY = { length: 4.6, width: 1.9, height: 0.75, clearance: 0.3 };

export interface CarBody {
  object: THREE.Group;
  dispose(): void;
}

export function makeBody(): CarBody {
  const group = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: "#3b5f8a", roughness: 0.55 });
  const glass = new THREE.MeshStandardMaterial({ color: "#1d2630", roughness: 0.25 });
  const rubber = new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.9 });
  const parts: THREE.BufferGeometry[] = [];
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number) => {
    parts.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  add(
    new THREE.BoxGeometry(BODY.width, BODY.height, BODY.length),
    paint,
    0,
    BODY.clearance + BODY.height / 2,
    0,
  );
  add(
    new THREE.BoxGeometry(BODY.width * 0.85, 0.55, BODY.length * 0.5),
    glass,
    0,
    BODY.clearance + BODY.height + 0.27,
    BODY.length * 0.05,
  );
  const wheel = new THREE.CylinderGeometry(0.33, 0.33, 0.25, 16);
  wheel.rotateZ(Math.PI / 2);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) add(wheel, rubber, sx * (BODY.width / 2 - 0.05), 0.33, sz * BODY.length * 0.32);
  return {
    object: group,
    dispose() {
      for (const g of new Set(parts)) g.dispose();
      for (const m of [paint, glass, rubber]) m.dispose();
    },
  };
}
