// `/scenes/<name>`: one scene of the scene book, drawn from the static release made by
// scripts/make-scenes.ts. `?camera=` picks ortho-front (straight on, the default), three-quarter or walk-eye.
import type { House } from "@opentown/contracts";
import {
  type Cut,
  Ground,
  type GroundPt,
  houseGroups,
  partLow,
  patternOf,
  type SceneCamera,
  shellColours,
  splitAtHeights,
  surfaceMaterial,
  surfaceTileSize,
  surfaceUVs,
  THREE,
  type TilePattern,
} from "@opentown/engine";

/** 0.188 dropped PCFSoftShadowMap; PCFShadowMap with a 1.5 texel radius keeps edges close to the old soft look. */
const SHADOW_RADIUS = 1.5;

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

/** The shell has no colours of its own; every part builder gives its own, so only these two are chosen here. */
const SHELL_COLOURS: Record<string, string> = { wall: "#e8e4da", roof: "#4b4d52" };
/** How far a garage cut runs out from the door, so its floor ramps up to the street. */
const CUT_LENGTH_M = 7;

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
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  document.title = scene.title;
  const three = new THREE.Scene();
  three.background = sky();
  const { min, max } = scene.snapshot.bounds;
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  const span = Math.max(max[0] - min[0], max[2] - min[2]);
  // Haze only on a perspective view, and only beyond the scene, so an elevation stays clear.
  const camDist = Math.hypot(cam.position[0] - cx, cam.position[2] - cz);
  const near = camDist + span * 0.6;
  if (!cam.ortho_height_m) three.fog = new THREE.Fog("#eaf1f7", near, near + 185);
  // The ground reaches past where the fog is total, so its edge never shows against the sky.
  const groundSize = Math.ceil(2 * (camDist + span + 300));
  three.add(new THREE.HemisphereLight("#e4f0ff", "#a59f8f", 1.7));
  const sun = new THREE.DirectionalLight("#fff4e2", 2.1);
  sun.position.set(cx - 20, 40, cz + 30);
  sun.target.position.set(cx, 0, cz);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = SHADOW_RADIUS;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  const half = Math.max(25, span * 0.75);
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 150 });
  three.add(sun, sun.target);
  // The ground stays at grade, just under the lowest at-grade part; it is cut locally in front of
  // and under a garage door that sits below grade.
  const parts = scene.houses.flatMap((h) => h.house.parts.map(({ part }) => ({ h, part })));
  const vOf = (p: object) => ("v" in p && typeof p.v === "number" ? p.v : 0);
  // A part reaches `first_floor_m` above the house's base, which a home's frame can raise above grade.
  const floorOf = (h: SceneFile["houses"][number]) => h.house.homes[0]?.frame?.first_floor_m ?? 0;
  const groundY =
    Math.min(
      0,
      ...parts
        .filter(({ part }) => part.kind !== "garage_door")
        .map(({ h, part }) => floorOf(h) + partLow(part)),
    ) - 0.01;
  const cuts: Cut[] = [];
  for (const { h, part } of parts) {
    if (part.kind !== "garage_door" || vOf(part) >= groundY) continue;
    const a = (h.placed.yaw_deg * Math.PI) / 180;
    const [sn, cs] = [Math.sin(a), Math.cos(a)];
    // House-local (x, z) to the ground's (east, north).
    const toEN = (x: number, z: number): GroundPt => [
      h.placed.at[0] + x * cs + z * sn,
      -(h.placed.at[1] - x * sn + z * cs),
    ];
    const { width_m: bw, depth_m: bd } = h.box;
    const f = {
      front: { o: [0, 0], t: [1, 0], n: [0, 1], len: bw },
      right: { o: [bw, 0], t: [0, -1], n: [1, 0], len: bd },
      back: { o: [bw, -bd], t: [-1, 0], n: [0, -1], len: bw },
      left: { o: [0, -bd], t: [0, 1], n: [-1, 0], len: bd },
    }[part.side];
    // Side frame (along the wall, metres out from it) to the ground's coordinates.
    const at = (u: number, out: number): GroundPt =>
      toEN(f.o[0]! + f.t[0]! * u + f.n[0]! * out, f.o[1]! + f.t[1]! * u + f.n[1]! * out);
    const u0 = Math.max(0, part.u - 0.2);
    const u1 = Math.min(f.len, part.u + part.w + 0.2);
    // A flat landing starts a little under the house (its end wall hides inside the body) and
    // reaches just past the door face; the ramp rises from there, so it never clips the door.
    const tuck = -Math.min(0.5, Math.min(bw, bd) / 2);
    const landing = 0.1;
    const mid = (u0 + u1) / 2;
    const sill_m = vOf(part) - groundY;
    cuts.push(
      {
        polygon: [at(u0, tuck), at(u1, tuck), at(u1, landing), at(u0, landing)],
        from: at(mid, landing),
        to: at(mid, landing),
        sill_m,
      },
      {
        polygon: [at(u0, landing), at(u1, landing), at(u1, CUT_LENGTH_M), at(u0, CUT_LENGTH_M)],
        from: at(mid, CUT_LENGTH_M),
        to: at(mid, landing),
        sill_m,
      },
    );
  }
  const groundModel = new Ground({ base: () => groundY, cuts });
  const gm = groundModel.mesh(
    [cx - groundSize / 2, -cz - groundSize / 2],
    [cx + groundSize / 2, -cz + groundSize / 2],
    groundSize / 4,
  );
  const addGround = (pos: number[], material: THREE.Material, textured: boolean) => {
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
    if (textured) {
      // One texture tile per metre.
      const uv: number[] = [];
      for (let i = 0; i < pos.length; i += 3) uv.push(pos[i]!, pos[i + 2]!);
      g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uv), 2));
    }
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    three.add(mesh);
  };
  addGround(gm.ground, new THREE.MeshLambertMaterial({ map: groundTexture() }), true);
  const concrete = new THREE.MeshLambertMaterial({ color: "#a8a8a2" });
  addGround(gm.floor, concrete, false);
  addGround(gm.walls, concrete, false);

  // The scene book is drawn the same everywhere, so its pictures hold: the phone material, not the desktop one.
  const lowPower = true;
  for (const h of scene.houses) {
    const groups = houseGroups(h.house, h.box, h.placed);
    const shellRgb = (kind: string): [number, number, number] => {
      const c = new THREE.Color(SHELL_COLOURS[kind] ?? SHELL_COLOURS.wall);
      return [c.r, c.g, c.b];
    };
    // The lowest wall corner and the roof's lowest corner: where the base shade and the eave shade are measured from.
    const ys = (kind: string) => (groups.find((g) => g.kind === kind && !g.col)?.tris ?? []).map((v) => v[1]);
    const wallLow0 = Math.min(...ys("wall"));
    const eaveLow = Math.min(...ys("roof"));
    const overhangs = h.house.parts.some(
      (p) => p.part.kind === "roof" && p.part.form !== "flat" && p.part.overhang_m > 0,
    );
    const addSurface = (
      pos: Float32Array,
      colour: Float32Array,
      pattern: TilePattern,
      offset = true,
      shadows = true,
      doubleSided = true,
    ) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(colour, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(surfaceUVs(pos, ...surfaceTileSize(pattern)), 2));
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, surfaceMaterial(lowPower, pattern, offset, doubleSided));
      mesh.castShadow = mesh.receiveShadow = shadows;
      three.add(mesh);
    };
    // A house whose body stops above the lowered ground stands on a plinth down to it.
    const low = Math.min(...(groups[0]?.tris ?? []).map((v) => v[1]));
    const plinth = Number.isFinite(low) && low - groundY > 0.001;
    // One base for plinth and wall, so the base shade does not step where they meet.
    const wallLow = plinth ? groundY : wallLow0;
    if (plinth) {
      const box = new THREE.BoxGeometry(h.box.width_m, low - groundY, h.box.depth_m)
        .translate(h.box.width_m / 2, groundY + (low - groundY) / 2, -h.box.depth_m / 2)
        .toNonIndexed();
      box.rotateY((h.placed.yaw_deg * Math.PI) / 180);
      box.translate(h.placed.at[0], 0, h.placed.at[1]);
      const pos = splitAtHeights(box.getAttribute("position").array, [groundY + 0.4]);
      addSurface(pos, shellColours(pos, shellRgb("wall"), groundY, null), "stucco", false, true, false);
    }
    for (const { kind, tris, col } of groups) {
      const pos = new Float32Array(tris.flat());
      if (col) {
        // A part carries the colour its builder gave each corner.
        addSurface(pos, new Float32Array(col.flat()), patternOf(kind));
      } else if (kind === "roof") {
        addSurface(pos, shellColours(pos, shellRgb(kind), -Infinity, null), "asphalt_shingle", false);
      } else {
        // The eave shade only where a roof overhangs, and the walls cut at the edges of each band.
        const eave = overhangs && Number.isFinite(eaveLow) ? eaveLow : null;
        const cuts = [wallLow + 0.4, ...(eave === null ? [] : [eave - 0.6])];
        const wall = splitAtHeights(pos, cuts);
        addSurface(wall, shellColours(wall, shellRgb("wall"), wallLow, eave), "stucco", false, true, false);
      }
    }
  }

  const frame = (): THREE.Camera => {
    const aspect = innerWidth / innerHeight;
    let camera: THREE.Camera;
    if (cam.ortho_height_m) {
      // Never crop: tall enough for the height, and wide enough for the width at this aspect.
      const h = Math.max(cam.ortho_height_m, (cam.ortho_width_m ?? 0) / aspect);
      camera = new THREE.OrthographicCamera(-(h * aspect) / 2, (h * aspect) / 2, h / 2, -h / 2, 0.1, 500);
    } else camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 500);
    camera.position.set(cam.position[0], cam.position[1], cam.position[2]);
    camera.lookAt(cam.target[0], cam.target[1], cam.target[2]);
    return camera;
  };
  renderer.render(three, frame());
  addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight, false);
    renderer.render(three, frame());
  });
  window.__opentown = { ready: true };
}
