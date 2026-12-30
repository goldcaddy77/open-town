// The smallest GLB a test needs: triangles by finish, no compression.
export function glbOf(
  meshes: { finish: string; pos: number[]; nor: [number, number, number] }[],
): Uint8Array {
  const views: number[][] = [];
  const accessors: unknown[] = [];
  const put = (values: number[]) => {
    const min = [0, 1, 2].map((k) => Math.min(...values.filter((_, i) => i % 3 === k)));
    const max = [0, 1, 2].map((k) => Math.max(...values.filter((_, i) => i % 3 === k)));
    views.push(values);
    accessors.push({
      bufferView: views.length - 1,
      componentType: 5126,
      count: values.length / 3,
      type: "VEC3",
      min,
      max,
    });
    return accessors.length - 1;
  };
  const drawn = meshes.map((m, material) => ({
    name: m.finish,
    primitives: [
      {
        material,
        attributes: { POSITION: put(m.pos), NORMAL: put(m.pos.map((_, i) => m.nor[i % 3]!)) },
      },
    ],
  }));
  let byteOffset = 0;
  const bufferViews = views.map((v) => {
    const view = { buffer: 0, byteOffset, byteLength: v.length * 4 };
    byteOffset += v.length * 4;
    return view;
  });
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: drawn.map((_, i) => i) }],
    nodes: drawn.map((_, mesh) => ({ mesh })),
    meshes: drawn,
    materials: meshes.map((m) => ({ name: m.finish })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };
  let json = JSON.stringify(doc);
  while (json.length % 4) json += " ";
  const out = new Uint8Array(12 + 8 + json.length + 8 + byteOffset);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, json.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(new TextEncoder().encode(json), 20);
  const bin = 20 + json.length;
  dv.setUint32(bin, byteOffset, true);
  dv.setUint32(bin + 4, 0x004e4942, true);
  for (const [i, v] of views.flat().entries()) dv.setFloat32(bin + 8 + i * 4, v, true);
  return out;
}
