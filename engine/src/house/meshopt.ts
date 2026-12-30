// The reader of meshopt-packed buffers in a GLB, fetched only by a caller that has such a model.
export interface Meshopt {
  ready: Promise<unknown>;
  decodeGltfBuffer(
    target: Uint8Array,
    count: number,
    size: number,
    source: Uint8Array,
    mode: string,
    filter: string,
  ): void;
}

export async function meshoptDecoder(): Promise<Meshopt> {
  const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  await MeshoptDecoder.ready;
  return MeshoptDecoder as unknown as Meshopt;
}
