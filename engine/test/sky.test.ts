import { expect, test } from "bun:test";
import { readSkySetting } from "@opentown/contracts";
import * as THREE from "three";
import {
  brightAzimuth,
  DRAWN_LIGHT_MIN_ELEVATION_DEG,
  horizonColor,
  hoursFromSolarNoon,
  loadDrawnSky,
  loadSky,
  PHONE_SKY_WIDTH,
  type Pixels,
  skyForSun,
  skyGeometry,
  skySize,
  towardSun,
} from "../src/render/sky";

/** A small generated sky: blue above, a pale band at the horizon, a bright patch at a chosen column. */
function generated(w = 64, h = 32, sunCol = 16): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const near = y >= h / 2 - 2 ? 1 : 0;
      data.set(near ? [200, 220, 235, 255] : [80, 140, 210, 255], i);
      if (y < 6 && Math.abs(x - sunCol) < 2) data.set([255, 255, 250, 255], i);
    }
  return { data, width: w, height: h };
}

test("the setting is read with defaults, and a bad one is no sky", () => {
  const s = readSkySetting({ sky: { image: "https://example.org/sky.jpg" } });
  expect(s?.brightness).toBeCloseTo(1.1);
  expect(s?.rotation_deg).toBe(0);
  expect(readSkySetting({})).toBeNull();
  expect(readSkySetting({ sky: { image: "not an address" } })).toBeNull();
  expect(readSkySetting({ sky: { image: "https://example.org/a.jpg", brightness: 9 } })).toBeNull();
});

test("the horizon color comes from the picture's horizon rows", () => {
  expect(horizonColor(generated())).toBe("#c8dcec");
  // Brightness is applied in linear light, as the dome's material does, so fog and dome agree.
  expect(horizonColor(generated(), 1.1)).toBe("#d0e4f4");
});

test("the same picture with every byte moved by 1 gives the same horizon color and sun direction", () => {
  const a = generated();
  for (const d of [1, -1]) {
    const b = { ...a, data: Uint8ClampedArray.from(a.data as Uint8ClampedArray, (v) => v + d) };
    expect(horizonColor(b)).toBe(horizonColor(a));
    expect(brightAzimuth(b, 30)).toBe(brightAzimuth(a, 30));
  }
});

test("the bright side follows the picture and its rotation", () => {
  const a = brightAzimuth(generated());
  const b = brightAzimuth(generated(), 90);
  // Three turns a mesh about the vertical counter-clockwise seen from above, so the bright side moves back.
  expect((a - b + 360) % 360).toBeCloseTo(90, 0);
  // A quarter of the way round the picture is a quarter turn from a patch at the start.
  const c = brightAzimuth(generated(64, 32, 48));
  expect((c - a + 360) % 360).toBeCloseTo(180, 0);
});

test("the dome is built from the loaded picture, brightened, and still", async () => {
  const dome = await loadSky(
    { image: "https://example.org/sky.jpg", rotation_deg: 30, brightness: 1.1, credit: "Sky: test" },
    async () => ({ ...generated(), texture: new THREE.Texture() }),
  );
  expect(dome.horizon).toBe("#d0e4f4");
  expect(dome.credit).toBe("Sky: test");
  expect((dome.mesh.material as THREE.ShaderMaterial).uniforms.brightness?.value).toBeCloseTo(1.1);
  expect((dome.mesh.material as THREE.ShaderMaterial).transparent).toBe(false);
  expect(dome.mesh.renderOrder).toBeLessThan(0);
  expect(dome.mesh.rotation.y).toBeCloseTo((30 * Math.PI) / 180);
});

test("a failed load rejects, so the viewer keeps the painted sky", async () => {
  await expect(
    loadSky({ image: "https://example.org/x.jpg", rotation_deg: 0, brightness: 1, credit: "c" }, async () => {
      throw new Error("no");
    }),
  ).rejects.toThrow();
});

test("the dome is the upper half only, and fades to nothing at the horizon", () => {
  const g = skyGeometry(100);
  const pos = g.getAttribute("position");
  const color = g.getAttribute("fade");
  expect(color.itemSize).toBe(1);
  let low = 0;
  for (let i = 0; i < pos.count; i++) {
    expect(pos.getY(i)).toBeGreaterThan(-1e-6);
    // Straight up is fully the picture; at the equator nothing of it shows.
    if (pos.getY(i) > 99.9) expect(color.getX(i)).toBe(1);
    if (pos.getY(i) < 1e-6) {
      expect(color.getX(i)).toBeCloseTo(0, 6);
      low++;
    }
  }
  expect(low).toBeGreaterThan(0);
  // The picture's sky rows (the top half) fill the dome: v runs from 1 at the top down to 0.5 at the equator.
  const uv = g.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    expect(uv.getY(i)).toBeGreaterThanOrEqual(0.5 - 1e-6);
    expect(uv.getY(i)).toBeLessThanOrEqual(1 + 1e-6);
  }
});

test("a phone draws the sky at 1536 px wide, never larger than the picture, and a desktop keeps it whole", () => {
  expect(PHONE_SKY_WIDTH).toBe(1536);
  expect(skySize(true, 3072, 1536)).toEqual({ width: 1536, height: 768 });
  expect(skySize(false, 3072, 1536)).toEqual({ width: 3072, height: 1536 });
  expect(skySize(true, 512, 256)).toEqual({ width: 512, height: 256 });
});

test("the sky loader is told when the page is a phone", async () => {
  let seen: boolean | undefined;
  await loadSky(
    { image: "https://example.org/x.jpg", rotation_deg: 0, brightness: 1, credit: "c" },
    async (_url, lowPower) => {
      seen = lowPower;
      return { data: new Uint8Array(16 * 8 * 4), width: 16, height: 8, texture: new THREE.Texture() };
    },
    true,
  );
  expect(seen).toBe(true);
});

test("the hour picks the sky: the photograph at midday and in the dark, a drawn sky between", () => {
  const at = (elevation_deg: number, hours: number) => skyForSun({ elevation_deg }, hours);
  expect(at(60, 0)).toEqual({ kind: "photo" });
  expect(at(25, -4)).toEqual({ kind: "photo" });
  expect(at(24.9, -4)).toEqual({ kind: "drawn", look: "morning" });
  expect(at(10, 5)).toEqual({ kind: "drawn", look: "golden" });
  expect(at(0, -6)).toEqual({ kind: "drawn", look: "morning" });
  expect(at(-0.1, 6)).toEqual({ kind: "photo" });
  expect(at(-30, 6)).toEqual({ kind: "photo" });
  // Winter midday: the sun stays low, and just after noon is still the photograph, not the evening.
  expect(at(24.8, 0.5)).toEqual({ kind: "photo" });
  expect(at(14.2, 0.5)).toEqual({ kind: "photo" });
  expect(at(14.2, 2.5)).toEqual({ kind: "photo" });
  expect(at(14.2, 2.6)).toEqual({ kind: "drawn", look: "golden" });
  expect(at(14.2, -2.6)).toEqual({ kind: "drawn", look: "morning" });
});

test("hours from solar noon follow the longitude and wrap round midnight", () => {
  expect(hoursFromSolarNoon(new Date("2026-06-21T12:00:00Z"), 0)).toBeCloseTo(0, 6);
  expect(hoursFromSolarNoon(new Date("2026-06-21T17:30:00Z"), -75)).toBeCloseTo(0.5, 6);
  expect(hoursFromSolarNoon(new Date("2026-06-21T07:00:00Z"), 0)).toBeCloseTo(-5, 6);
  expect(hoursFromSolarNoon(new Date("2026-06-21T23:00:00Z"), 15)).toBeCloseTo(-12, 6);
  expect(hoursFromSolarNoon(new Date("2026-06-21T22:00:00Z"), 15)).toBeCloseTo(11, 6);
});

test("the direction toward the sun is a unit vector: east up to the right, north is -z", () => {
  const near = (a: number[], b: number[]) => {
    for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i]!, 6);
  };
  near(towardSun({ azimuth_deg: 0, elevation_deg: 0 }), [0, 0, -1]);
  near(towardSun({ azimuth_deg: 90, elevation_deg: 0 }), [1, 0, 0]);
  near(towardSun({ azimuth_deg: 123, elevation_deg: 90 }), [0, 1, 0]);
  const v = towardSun({ azimuth_deg: 250, elevation_deg: 17 });
  expect(Math.hypot(...v)).toBeCloseTo(1, 6);
});

test("their sky is built with the sun where the light is, and its look sets the fog color", async () => {
  const toward = towardSun({ azimuth_deg: 80, elevation_deg: DRAWN_LIGHT_MIN_ELEVATION_DEG });
  const morning = await loadDrawnSky("morning", toward);
  const golden = await loadDrawnSky("golden", toward);
  const uniforms = (morning.mesh.material as THREE.ShaderMaterial).uniforms;
  expect((uniforms.towardSun?.value as THREE.Vector3).toArray()).toEqual(
    new THREE.Vector3(...toward).normalize().toArray(),
  );
  expect(morning.horizon).toBe("#ffebd4");
  expect(golden.horizon).toBe("#ffcea0");
  expect(morning.mesh.renderOrder).toBeLessThan(0);
  morning.dispose();
  golden.dispose();
});
