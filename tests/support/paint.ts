// An invented street's paint, as a layer pack on the invented town: a yellow center line, white lane dashes, a bike
// lane edge, and a red bus lane laid as a filled shape on the road. Each line names its own color and width.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { HILL_ORIGIN } from "./hill";

const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const collection = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });

/** The road the paint lies on runs east along n = 0, 7.5 m wide: its edges are at n = -3.75 and 3.75. */
export function paintFeatures() {
  const line = (id: string, color: string, width: number, pts: [number, number][]) => ({
    type: "Feature",
    properties: { mark_no: id, paint: color, width_m: width },
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => lonLat(e, n)) },
  });
  const lines = [
    line("C1", "yellow", 0.12, [
      [-140, 0],
      [-20, 0],
    ]),
    // The bike lane's edge, on the north side.
    line("B1", "white", 0.15, [
      [-140, 2.3],
      [-20, 2.3],
    ]),
  ];
  // Lane dashes 3 m long every 9 m, on the south side.
  for (let k = 0; k < 13; k++)
    lines.push(
      line(`D${k}`, "white", 0.1, [
        [-140 + k * 9, -2.2],
        [-137 + k * 9, -2.2],
      ]),
    );
  // The bus lane: the north lane for 40 m, red.
  const [e0, e1, n0, n1] = [-100, -60, 2.4, 3.7];
  const bus = {
    type: "Feature",
    properties: { lane_no: "R1", paint: "red" },
    geometry: {
      type: "Polygon",
      coordinates: [[lonLat(e0, n0), lonLat(e1, n0), lonLat(e1, n1), lonLat(e0, n1), lonLat(e0, n0)]],
    },
  };
  return { lines, bus };
}

export function writePaintPack(dir: string): void {
  mkdirSync(join(dir, "data"), { recursive: true });
  const { lines, bus } = paintFeatures();
  writeFileSync(join(dir, "data/marks.geojson"), collection(lines));
  writeFileSync(join(dir, "data/bus.geojson"), collection([bus]));
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Works",
    license: "testville-open",
    attribution: "Testville Works",
  });
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-paint",
      version: "1.0.0",
      kind: "layer",
      title: "Paint on an invented street",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("marks"), source("bus")],
      attributes: [
        { key: "marking.color", type: "string", label: "Paint" },
        { key: "marking.width_m", type: "number", label: "Width" },
      ],
      layers: [
        {
          key: "marks",
          title: "Lane markings",
          entity_kind: "marking",
          geometry: "line",
          from: "marks",
          id: "mark_no",
          fields: {
            "marking.color": { from: "paint" },
            "marking.width_m": { from: "width_m" },
          },
          method: "recorded",
          render: { recipe: "line", color_from: "marking.color", width: "marking.width_m" },
        },
        {
          key: "bus-lane",
          title: "Bus lane",
          entity_kind: "bus_lane",
          geometry: "polygon",
          from: "bus",
          id: "lane_no",
          fields: { "marking.color": { from: "paint" } },
          method: "recorded",
          render: { recipe: "surface", on_road: true, color_from: "marking.color" },
        },
      ],
    }),
  );
}
