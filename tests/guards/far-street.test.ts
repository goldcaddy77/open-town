import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { FAR_STREET } from "../support/far-street";
import { type Pinhole, project } from "../support/picture";

const DATA = join(import.meta.dir, "../fixtures/packs/zz-testville/data");
// The invented town's frame: its origin, and a ground rising 1 cm per metre east (tests/fixtures/make-testville.ts).
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
const ground = (e: number) => 0.01 * e;
const HOUSES = ["TV-102", "TV-103", "TV-104", "TV-105"];

type Feature = { properties: Record<string, unknown>; geometry: { coordinates: [number, number][][] } };
const features = (file: string): Feature[] => JSON.parse(readFileSync(join(DATA, file), "utf8")).features;
const ring = (f: Feature) => f.geometry.coordinates[0]!.map(([lon, lat]) => P.toLocal(lon!, lat!, 0));
const structures = features("structures.geojson").map((f) => ({
  ref: f.properties.ref as string,
  ring: ring(f),
  tall: (f.properties.eaves_m as number) - (f.properties.ground_m as number),
}));

const houses = structures.filter((s) => HOUSES.includes(s.ref));
const eMiddle = houses.flatMap((h) => h.ring).reduce((s, p, _, all) => s + p[0]! / all.length, 0);
const e = eMiddle + FAR_STREET.eastOfMiddleM;
const cam: Pinhole = {
  at: { e, n: FAR_STREET.eyeNorthM, u: ground(e) + FAR_STREET.eyeHeightM },
  yaw_deg: FAR_STREET.yaw_deg,
  pitch_deg: FAR_STREET.pitch_deg,
  vfov_deg: FAR_STREET.vfov_deg,
  width: FAR_STREET.width,
  height: FAR_STREET.height,
};
const inFrame = (p: { e: number; n: number; u: number }) => {
  const at = project(cam, p);
  return !!at && at.x >= 0 && at.x < cam.width && at.y >= 0 && at.y < cam.height;
};
/** The walls' corners and mid-points, at the ground and at the eave. */
const wallPoints = (s: (typeof structures)[number]) =>
  s.ring.slice(0, -1).flatMap(([e, n], i, r) => {
    const [e2, n2] = r[(i + 1) % r.length]!;
    return [0, 0.5].flatMap((t) =>
      [0, s.tall].map((u) => ({ e: e! + (e2! - e!) * t, n: n! + (n2! - n!) * t, u: ground(e!) + u })),
    );
  });

const [camE, camN] = [cam.at.e, cam.at.n];
/** Whether the straight line from the camera to the point crosses the walls of the structure (a prism of the outline). */
function blocks(s: (typeof structures)[number], p: { e: number; n: number; u: number }): boolean {
  const steps = 200;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const q = { e: camE + (p.e - camE) * t, n: camN + (p.n - camN) * t, u: cam.at.u + (p.u - cam.at.u) * t };
    if (q.u > ground(q.e) + s.tall) continue;
    let inside = false;
    for (let a = 0, b = s.ring.length - 1; a < s.ring.length; b = a++) {
      const [ae, an] = s.ring[a]!;
      const [be, bn] = s.ring[b]!;
      if (an! > q.n !== bn! > q.n && q.e < ((be! - ae!) * (q.n - an!)) / (bn! - an!) + ae!) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

test("the far street picture sees each of the four houses, and no neighbour stands in front of any", () => {
  const neighbours = structures.filter((s) => !HOUSES.includes(s.ref));
  for (const h of houses) {
    const others = structures.filter((s) => s.ref !== h.ref);
    const seen = wallPoints(h).filter((p) => inFrame(p) && !others.some((s) => blocks(s, p)));
    expect(
      seen.length,
      `${h.ref} has wall points in the frame with a clear line to them`,
    ).toBeGreaterThanOrEqual(2);
    // Only the four houses may hide a part of a house; an unrelated neighbour hides none.
    const hidden = wallPoints(h).filter((p) => inFrame(p) && neighbours.some((s) => blocks(s, p)));
    expect(hidden, `${h.ref} is not hidden by a neighbour`).toEqual([]);
  }
});

test("the far street picture shows no carriageway", () => {
  // Orchard Way's strip (|n| <= 3.75) and Kiln Road's (|e| <= 4.5, n from 0 to 110): every ground point of both, a metre apart.
  const strips: { e: number; n: number; u: number }[] = [];
  for (let x = -250; x <= 250; x++)
    for (let y = -3.75; y <= 3.75; y += 0.75) strips.push({ e: x, n: y, u: ground(x) });
  for (let x = -4.5; x <= 4.5; x += 0.75)
    for (let y = 0; y <= 110; y++) strips.push({ e: x, n: y, u: ground(x) });
  expect(strips.filter(inFrame)).toEqual([]);
  expect(FAR_STREET.eyeNorthM).toBeGreaterThan(3.75);
});
