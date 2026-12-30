import { expect, test } from "bun:test";
import { type ChunkFeature, type HouseModel, projector, readModelClaim } from "@opentown/contracts";
import * as THREE from "three";
import { glbOf } from "../../tests/support/glb";
import { Ground } from "../src/ground";
import {
  buildModels,
  forgetUndrawn,
  modelDoubles,
  modelDrive,
  modelPoint,
  readModel,
} from "../src/house/model";
import { building } from "../src/recipes/building";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const plain = () => new THREE.MeshBasicMaterial();
/** A wall 4 m wide at the front, and one 9 m behind it. */
const glb = glbOf([
  { finish: "wall", pos: [-2, 0, 0, 2, 0, 0, 2, 3, 0], nor: [0, 0, 1] },
  { finish: "back", pos: [2, 0, -9, -2, 0, -9, -2, 3, -9], nor: [0, 0, -1] },
]);
const finishes = {
  wall: { color: "#ff0000", pattern: "clapboard", title: "Clapboard siding", method: "observed_photo" },
  back: { color: "#00ff00", pattern: "plain", title: "Back wall", method: "observed_photo" },
};
const claim = {
  v: 1,
  at: [12, 48],
  front_bearing_deg: 90,
  finishes,
  seen_from_z: -1,
  drive: { x: [-2, 1], z: [-0.5, 5.5], drop_m: 1.5, apron_m: 2, finish: "wall" },
  trees: [[3, 4]],
  marks: [{ text: "7", at: [0, 2, 0.1], size_m: 0.2 }],
  glb: Buffer.from(glb).toString("base64"),
};
const { glb: _, ...placed } = readModelClaim(claim);
const spec: HouseModel = { ...placed, mesh: { url: "blobs/x.json", sha256: "0".repeat(64), bytes: 1 } };
const bytes = () => new Uint8Array(glb).buffer as ArrayBuffer;

test("a claim is refused when its mesh is not a whole GLB, or names a finish it does not describe", () => {
  expect(() =>
    readModelClaim({ ...claim, glb: Buffer.from("not a model at all").toString("base64") }),
  ).toThrow("GLB");
  expect(() =>
    readModelClaim({ ...claim, glb: Buffer.from(glb.subarray(0, -4)).toString("base64") }),
  ).toThrow("GLB");
  expect(() => readModelClaim({ ...claim, finishes: { wall: finishes.wall } })).toThrow("back");
});

interface Doc {
  scenes?: object[];
  nodes: object[];
  meshes: { primitives: { mode?: number; attributes: { NORMAL?: number } }[] }[];
  materials: { name: string }[];
  buffers: { byteLength: number; uri?: string }[];
  images?: object[];
  extensionsRequired?: string[];
}
/** The invented GLB with its description changed. */
function withDoc(change: (doc: Doc) => void): string {
  const view = new DataView(glb.buffer);
  const length = view.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  change(doc);
  let json = JSON.stringify(doc);
  while (json.length % 4) json += " ";
  const rest = glb.subarray(20 + length);
  const out = Buffer.alloc(20 + json.length + rest.length);
  out.set(glb.subarray(0, 20));
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12);
  out.write(json, 20);
  out.set(rest, 20 + json.length);
  return out.toString("base64");
}

test("a claim is refused when the page could not draw its mesh, or would fetch something for it", () => {
  const refused: [(doc: Doc) => void, string][] = [
    [(d) => (d.scenes = [{ nodes: [] }]), "empty"],
    [(d) => delete d.scenes, "empty"],
    [(d) => (d.meshes = d.meshes.map(() => ({ primitives: [] }))), "empty"],
    [(d) => (d.meshes[0]!.primitives[0]!.mode = 1), "triangles"],
    [(d) => delete d.meshes[0]!.primitives[0]!.attributes.NORMAL, "normals"],
    [(d) => (d.extensionsRequired = ["KHR_draco_mesh_compression"]), "KHR_draco_mesh_compression"],
    [(d) => (d.buffers[0]!.byteLength += 4), "whole GLB"],
    [(d) => (d.buffers[0]!.uri = "https://example.invalid/x.bin"), "another file"],
    [(d) => (d.images = [{ uri: "https://example.invalid/x.png" }]), "texture"],
    [(d) => (d.materials[0]!.name = "constructor"), "constructor"],
  ];
  expect(() => readModelClaim({ ...claim, glb: withDoc(() => {}) })).not.toThrow();
  for (const [change, reason] of refused)
    expect(() => readModelClaim({ ...claim, glb: withDoc(change) })).toThrow(reason);
  const seen = { ...finishes, wall: { ...finishes.wall, method: "seen" } };
  expect(() => readModelClaim({ ...claim, finishes: seen })).toThrow();
});

test("a model that draws nothing is no model, so the building keeps its estimated shape", async () => {
  const empty = Uint8Array.from(
    Buffer.from(
      withDoc((d) => (d.scenes = [{ nodes: [] }])),
      "base64",
    ),
  );
  await expect(readModel(spec, empty.buffer)).rejects.toThrow("draws nothing");
});

test("a mesh that is not a house at its own origin is refused by publishing and by the page", async () => {
  const moved = [
    { translation: [0, 0, 1000] },
    { translation: [0, 10, 0] },
    { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1000, 0, 0, 1] },
    { translation: [1000, 0, 0] },
    { translation: [0, -1000, 0] },
    { scale: [0.001, 0.001, 0.001] },
    { scale: [1000, 1000, 1000] },
    { scale: [0, 0, 0] },
  ];
  for (const m of moved) {
    const text = withDoc((d) => (d.nodes = d.nodes.map((n) => ({ ...n, ...m }))));
    const file = Uint8Array.from(Buffer.from(text, "base64"));
    await expect(readModel(spec, file.buffer)).rejects.toThrow("not a house");
    expect(() => readModelClaim({ ...claim, glb: text })).toThrow("not a house");
  }
});

test("publishing measures a mesh through its nodes as the page does", async () => {
  // Turned a quarter about y, half the size, in a parent that moves it: still a house, 9 m deep made 4.5 m wide.
  const text = withDoc((d) => {
    const n = d.nodes.length;
    d.nodes = d.nodes.map((x) => ({
      ...x,
      rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      scale: [1, 1, 0.5],
    }));
    d.nodes.push({ children: Array.from({ length: n }, (_, i) => i), translation: [3, 0, -4] });
    d.scenes = [{ nodes: [n] }];
  });
  expect(() => readModelClaim({ ...claim, glb: text })).not.toThrow();
  const file = Uint8Array.from(Buffer.from(text, "base64"));
  expect((await readModel(spec, file.buffer)).meshes).toHaveLength(2);
});

test("only a house drawn from its model keeps the claim a tap reads", () => {
  const f = (id: string) => ({ properties: { _id: id, "house.model": {} } }) as unknown as ChunkFeature;
  const [drawn, failed] = [f("a"), f("b")];
  forgetUndrawn([drawn, failed], new Map([["a", 1]]));
  expect("house.model" in drawn.properties).toBe(true);
  expect("house.model" in failed.properties).toBe(false);
});

test("the front faces its bearing: +z runs that way, +x along the front", () => {
  const at = modelPoint(spec, frame);
  // Facing east: 5 m out of the front is 5 m east; along +x, seen from the street on the right hand, is north.
  expect(at(0, 5)[0]).toBeCloseTo(5, 6);
  expect(at(0, 5)[1]).toBeCloseTo(0, 6);
  expect(at(3, 0)[0]).toBeCloseTo(0, 6);
  expect(at(3, 0)[1]).toBeCloseTo(3, 6);
});

test("the mesh stands where the same points say, facing out, and a tap names its part", async () => {
  const model = await readModel(spec, bytes());
  const { pickables } = buildModels([{ owner: 4, model, ground: 2 }], frame, plain);
  const wall = pickables.find((p) => p.part(0)?.id === "wall")!;
  const pos = wall.mesh.geometry.getAttribute("position");
  const [e, n] = modelPoint(spec, frame)(-2, 0);
  expect(pos.getX(0)).toBeCloseTo(e, 5);
  expect(pos.getY(0)).toBeCloseTo(2, 5);
  expect(pos.getZ(0)).toBeCloseTo(-n, 5);
  expect(wall.mesh.geometry.getAttribute("normal").getX(0)).toBeCloseTo(1, 5);
  expect(wall.owner(0)).toBe(4);
  expect(wall.part(0)).toMatchObject({
    title: "Clapboard siding",
    how: "Checked against a photo",
    estimated: false,
  });
  // Behind what the photos show, everything says estimated, whatever its finish.
  const back = pickables.find((p) => p.part(0)?.id === "back")!;
  expect(back.part(0)).toMatchObject({ title: "Back wall", how: "Estimated", estimated: true });
});

test("houses share a mesh for each pattern", async () => {
  const model = await readModel(spec, bytes());
  const one = { model, ground: 0 };
  const { pickables } = buildModels(
    [
      { ...one, owner: 0 },
      { ...one, owner: 1 },
    ],
    frame,
    plain,
  );
  expect(pickables.length).toBe(2);
  const wall = pickables.find((p) => p.part(0)?.id === "wall")!;
  // One wall triangle and two of paving a house.
  expect([0, 1, 2, 3, 4, 5].map((t) => wall.owner(t))).toEqual([0, 0, 0, 1, 1, 1]);
});

test("the ground opens over a model's drive without drawing it, and a walker goes down it", () => {
  const d = modelDrive(spec, frame)!;
  const g = new Ground({ cuts: [d.cut] });
  const at = modelPoint(spec, frame);
  expect(g.height(...(at(0, 5.4) as [number, number]))).toBeGreaterThan(-0.05);
  expect(g.height(...(at(0, -0.4) as [number, number]))).toBeCloseTo(-1.475, 2);
  const mesh = g.mesh([-20, -20], [20, 20], 5);
  expect(mesh.floor.length + mesh.walls.length).toBe(0);
  let area = 0;
  for (let i = 0; i < mesh.ground.length; i += 9) {
    const p = mesh.ground;
    area +=
      Math.abs(
        (p[i + 3]! - p[i]!) * (p[i + 8]! - p[i + 2]!) - (p[i + 5]! - p[i + 2]!) * (p[i + 6]! - p[i]!),
      ) / 2;
  }
  expect(area).toBeCloseTo(1600 - 3 * 6, 4);
  expect(g.collisionWalls().length).toBeGreaterThan(0);
});

test("the town's copy of a model's tree or drive is not drawn, and others are", async () => {
  const doubled = modelDoubles([await readModel(spec, bytes())], frame);
  const at = modelPoint(spec, frame);
  const point = (x: number, z: number) => {
    const [e, n] = at(x, z);
    return { geometry: { type: "Point", coordinates: frame.toLonLat(e, n) } } as unknown as ChunkFeature;
  };
  expect(doubled("tree", point(3.5, 4))).toBe(true);
  expect(doubled("tree", point(6, 4))).toBe(false);
  expect(doubled("pole", point(3, 4))).toBe(false);
  const drive = (x: number) => {
    const ring = [
      [x, 0],
      [x + 1, 0],
      [x + 1, 4],
      [x, 4],
      [x, 0],
    ].map(([a, b]) => frame.toLonLat(...(at(a!, b!) as [number, number])));
    return { geometry: { type: "Polygon", coordinates: [ring] } } as unknown as ChunkFeature;
  };
  expect(doubled("driveway", drive(-1))).toBe(true);
  expect(doubled("driveway", drive(5))).toBe(false);
});

test("a building with a model is drawn by it alone, and still stops the walker", async () => {
  const model = await readModel(spec, bytes());
  const ring = [
    [-3, -3],
    [3, -3],
    [3, 3],
    [-3, 3],
    [-3, -3],
  ].map(([e, n]) => frame.toLonLat(e!, n!).slice(0, 2));
  const f = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: {
      _id: "b1",
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.top_elevation_m": 8,
    },
  } as unknown as ChunkFeature;
  const ctx = {
    frame,
    settings: {},
    // Any use of the ordinary shell would add its roof mesh to the pickables.
    materials: { shingle: { mat: plain(), w: 1, h: 1 } },
    hash: () => 0,
    lowPower: false,
    groundHeight: () => 0,
    models: new Map([["b1", model]]),
  };
  const canvas = globalThis.document;
  // The patterns draw on a canvas, which this test has none of.
  const blank = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === "createLinearGradient"
          ? () => ({ addColorStop() {} })
          : k === "createImageData" || k === "getImageData"
            ? (...a: number[]) => ({
                data: new Uint8ClampedArray((a.length > 2 ? a[2]! * a[3]! : a[0]! * a[1]!) * 4),
              })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = { createElement: () => ({ getContext: () => blank }) } as unknown as Document;
  try {
    const built = building.build([f], { recipe: "building" }, ctx);
    expect(built.pickables.map((p) => p.mesh.name).sort()).toEqual([
      "house-models-clapboard",
      "house-models-plain",
    ]);
    expect(built.solids?.map((s) => s.id)).toEqual(["b1"]);
  } finally {
    globalThis.document = canvas;
  }
});
