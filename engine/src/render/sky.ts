// The photographed sky: a still dome that rides with the camera. The pixel work (horizon color, the
// bright side) is pure and works on RGBA bytes, so it runs without a browser; the loading is one function.
import type { SkySetting } from "@opentown/contracts";
import * as THREE from "three";

export interface Pixels {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toByte = (l: number) => {
  const c = clamp(l, 0, 1);
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};
/** Horizon colors snap to steps of this many levels per channel, so a tiny difference in how a machine scales the picture gives the same fog. */
const HORIZON_STEP = 4;
const snap = (b: number) => clamp(Math.round(b / HORIZON_STEP) * HORIZON_STEP, 0, 255);

/**
 * The picture's own horizon: the mean color of the sky rows just above the middle, as `#rrggbb`. Brightness is
 * applied in linear light, as the dome's material does, so the fog and the dome's low edge are the same color.
 */
export function horizonColor(p: Pixels, brightness = 1): string {
  const mid = Math.floor(p.height / 2);
  const rows = Math.max(1, Math.round(p.height / 32));
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.max(0, mid - rows); y < mid; y++)
    for (let x = 0; x < p.width; x++) {
      const i = (y * p.width + x) * 4;
      for (let c = 0; c < 3; c++) sum[c]! += toLinear(p.data[i + c]!);
      n++;
    }
  const hex = (v: number) =>
    snap(toByte((v / Math.max(1, n)) * brightness))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(sum[0]!)}${hex(sum[1]!)}${hex(sum[2]!)}`;
}

/** The direction (degrees clockwise from north, as the dome is drawn after `rotation_deg`) of the picture's brightest sky. */
export function brightAzimuth(p: Pixels, rotationDeg = 0): number {
  // Only the upper half is sky. Weight each pixel by its luminance over a high cut, so the sun's glow wins.
  const lum: number[] = [];
  let max = 0;
  for (let y = 0; y < Math.floor(p.height / 2); y++)
    for (let x = 0; x < p.width; x++) {
      const i = (y * p.width + x) * 4;
      const l = 0.2126 * p.data[i]! + 0.7152 * p.data[i + 1]! + 0.0722 * p.data[i + 2]!;
      lum.push(l);
      if (l > max) max = l;
    }
  const cut = max * 0.92;
  let sx = 0;
  let sz = 0;
  lum.forEach((l, k) => {
    if (l < cut) return;
    const x = k % p.width;
    // Three's sphere: x = -cos(phi) sin(theta), z = sin(phi) sin(theta), phi = u * 2 pi; world north is -z.
    const phi = ((x + 0.5) / p.width) * Math.PI * 2 + (rotationDeg * Math.PI) / 180;
    sx += -Math.cos(phi) * l;
    sz += Math.sin(phi) * l;
  });
  const az = (Math.atan2(sx, -sz) * 180) / Math.PI;
  // Whole degrees, so a tiny difference in the pixels gives the same sun direction.
  return Math.round((az + 360) % 360) % 360;
}

export interface SkyDome {
  mesh: THREE.Mesh;
  /** Low edge of the sky and the fog, from the picture's horizon. */
  horizon: string;
  /** Where the picture's brightest sky is, degrees clockwise from north. */
  sunAzimuth: number;
  credit: string;
  /** Frees the geometry, picture and material. */
  dispose(): void;
}

/** Width of the sky picture on a phone, pixels. */
export const PHONE_SKY_WIDTH = 1536;

export type ImageLoader = (
  url: string,
  /** A phone: the picture is drawn smaller and without mips. */
  lowPower?: boolean,
) => Promise<Pixels & { texture: THREE.Texture }>;

/**
 * The size of the sky picture on the GPU. A phone screen 390 px wide shows about 40 degrees of the dome across,
 * under 10 pixels a degree, and the picture is clouds and haze with no fine detail, so 1536 px for the full
 * circle (4.3 px a degree) is kept and the 3072 px original is not. Never larger than the picture itself.
 */
export function skySize(lowPower: boolean, width: number, height: number): { width: number; height: number } {
  if (!lowPower || width <= PHONE_SKY_WIDTH) return { width, height };
  return { width: PHONE_SKY_WIDTH, height: Math.max(1, Math.round((height * PHONE_SKY_WIDTH) / width)) };
}
/** The browser loader: `crossOrigin` set so the picture can be both drawn and read. */
export const loadSkyImage: ImageLoader = (url, lowPower = false) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => reject(new Error(`the sky picture could not be loaded: ${url}`));
    img.onload = () => {
      try {
        // A small copy is enough to read the horizon and the bright side.
        const w = 512;
        const h = 256;
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const g = c.getContext("2d");
        if (!g) return reject(new Error("no 2d canvas"));
        g.drawImage(img, 0, 0, w, h);
        let tex: THREE.Texture;
        if (lowPower) {
          // A phone keeps one smaller copy and no mips, so the full picture is freed once drawn.
          const size = skySize(true, img.naturalWidth || img.width, img.naturalHeight || img.height);
          const small = document.createElement("canvas");
          small.width = size.width;
          small.height = size.height;
          const sg = small.getContext("2d");
          if (!sg) return reject(new Error("no 2d canvas"));
          sg.drawImage(img, 0, 0, size.width, size.height);
          tex = new THREE.CanvasTexture(small);
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
        } else tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        resolve({ data: g.getImageData(0, 0, w, h).data, width: w, height: h, texture: tex });
      } catch (e) {
        reject(e);
      }
    };
    img.src = url;
  });

/** Radians above the equator over which the dome fades into the horizon color. */
const FADE_BAND = (16 * Math.PI) / 180;

/**
 * The upper half of the sphere, with the picture's sky rows mapped onto it. Its low edge fades to nothing over a
 * band above the equator, so the scene background (the picture's horizon color, also the fog) shows there and
 * below: land fades into sky with no line, and no ground or tree from the picture ever shows.
 */
export function skyGeometry(radius = 840): THREE.SphereGeometry {
  const g = new THREE.SphereGeometry(radius, 48, 48, 0, Math.PI * 2, 0, Math.PI / 2);
  const uv = g.getAttribute("uv");
  const pos = g.getAttribute("position");
  const fade = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    uv.setY(i, 0.5 + 0.5 * uv.getY(i));
    const pitch = Math.asin(clamp(pos.getY(i) / radius, -1, 1));
    const t = clamp(pitch / FADE_BAND, 0, 1);
    fade[i] = t * t * (3 - 2 * t);
  }
  uv.needsUpdate = true;
  g.setAttribute("fade", new THREE.BufferAttribute(fade, 1));
  return g;
}

/** Loads the picture and builds the dome. Rejects when the picture fails, and the caller keeps the painted sky. */
export async function loadSky(
  setting: SkySetting,
  load: ImageLoader = loadSkyImage,
  lowPower = false,
): Promise<SkyDome> {
  const img = await load(setting.image, lowPower);
  // Opaque, so it draws first (renderOrder) and behind everything, as far as the camera sees. The picture is
  // blended into the horizon color inside the shader, so no transparency is needed for the soft low edge.
  const horizon = horizonColor(img, setting.brightness);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: img.texture },
      brightness: { value: setting.brightness },
      horizon: { value: new THREE.Color(horizon) },
    },
    vertexShader: `
      attribute float fade;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        vUv = uv;
        vFade = fade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D map;
      uniform float brightness;
      uniform vec3 horizon;
      varying vec2 vUv;
      varying float vFade;
      void main() {
        vec3 c = mix(horizon, texture2D(map, vUv).rgb * brightness, vFade);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
    transparent: false,
  });
  const mesh = new THREE.Mesh(skyGeometry(), material);
  mesh.rotation.y = (setting.rotation_deg * Math.PI) / 180;
  mesh.renderOrder = -10;
  return {
    mesh,
    horizon,
    sunAzimuth: brightAzimuth(img, setting.rotation_deg),
    credit: setting.credit,
    dispose() {
      mesh.geometry.dispose();
      img.texture.dispose();
      material.dispose();
    },
  };
}

/** Above this sun height (degrees) the photographed sky fits the hour: it is a midday picture. */
export const PHOTO_FROM_ELEVATION_DEG = 25;
/** Within this many hours of solar noon the photograph stays whatever the sun's height, so a winter midday is not given an evening sky. */
export const PHOTO_HOURS_FROM_NOON = 2.5;
/** The lowest the light is set for a drawn sky, degrees: lower and the shadows run past the shadow map. */
export const DRAWN_LIGHT_MIN_ELEVATION_DEG = 8;

/** Which sky an hour gets: the photograph, or a sky drawn in code with the look of the morning or of the evening. */
export type HourSky = { kind: "photo" } | { kind: "drawn"; look: "morning" | "golden" };

/**
 * Hours from solar noon at a longitude for a moment, negative in the morning: mean solar time, which is within a
 * quarter of an hour of the sun's own.
 */
export function hoursFromSolarNoon(when: Date, lonDeg: number): number {
  const solar =
    (when.getUTCHours() + when.getUTCMinutes() / 60 + when.getUTCSeconds() / 3600 + lonDeg / 15) % 24;
  return ((((solar - 12) % 24) + 36) % 24) - 12;
}

/**
 * The sky for the hour. The photograph is kept when the sun is `PHOTO_FROM_ELEVATION_DEG` or more up, within
 * `PHOTO_HOURS_FROM_NOON` of solar noon, or below the horizon (no sun in the sky to follow: the fixed light stays as
 * before, and the night look is the town's `dark` lighting). Otherwise the drawn sky, with its morning look before
 * solar noon and its golden look after it.
 */
export function skyForSun(sun: { elevation_deg: number }, hoursFromNoon: number): HourSky {
  if (
    sun.elevation_deg >= PHOTO_FROM_ELEVATION_DEG ||
    sun.elevation_deg < 0 ||
    Math.abs(hoursFromNoon) <= PHOTO_HOURS_FROM_NOON
  )
    return { kind: "photo" };
  return { kind: "drawn", look: hoursFromNoon < 0 ? "morning" : "golden" };
}

/** The direction toward a sun (x east, y up, z south, as the scene is laid out), a unit vector. */
export function towardSun(sun: { azimuth_deg: number; elevation_deg: number }): [number, number, number] {
  const az = (sun.azimuth_deg * Math.PI) / 180;
  const el = (sun.elevation_deg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

/** The light a drawn sky sets: the sun's colour and strength, and the sky and ground light, for each look. */
export const DRAWN_LIGHT = {
  morning: { sun: "#ffe0bd", sunIntensity: 3, sky: "#cfddf5", ground: "#a08c74", skyIntensity: 1.05 },
  golden: { sun: "#ffc590", sunIntensity: 2.8, sky: "#dccfe4", ground: "#9a8270", skyIntensity: 0.95 },
} as const;

/** What the adapter uses of their module. */
interface TheirDaylight {
  riverDaylight(
    sun: THREE.Vector3,
    airColor?: THREE.Color,
  ): { material: THREE.ShaderMaterial; set(name: string, lite?: boolean): boolean };
}

export interface DrawnSky {
  mesh: THREE.Mesh;
  /** Low edge of the sky and the fog. */
  horizon: string;
  dispose(): void;
}

/** The dome's radius, metres: inside the camera's far plane, and the shader draws it at the far plane anyway. */
const DRAWN_RADIUS_M = 900;

/**
 * Their sky (`viewer/river-daylight.mjs`: colour, clouds and a sun disc drawn in code for the hour), on a sphere that
 * rides with the camera. Loaded as its own chunk, so a visit in the photograph's hours never downloads it. Their
 * scene is in their unit and ours in metres; the shader works on directions, so nothing is converted, except that it also reads the
 * camera's height and place divided by 6800 for the drift of the clouds, which in metres is about 3.3 times weaker (not
 * visible at street level). The cloud texture (512 x 512) is built on first use, about 35 ms, after the street is drawn.
 */
export async function loadDrawnSky(
  look: "morning" | "golden",
  toward: readonly [number, number, number],
  lowPower = false,
): Promise<DrawnSky> {
  const theirs = (await import("../../../viewer/river-daylight.mjs")) as unknown as TheirDaylight;
  const sun = new THREE.Vector3(...toward).normalize();
  const daylight = theirs.riverDaylight(sun);
  daylight.set(look, lowPower);
  const material = daylight.material;
  const low = (material.uniforms.low?.value as THREE.Color).clone();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(DRAWN_RADIUS_M, 32, 16), material);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return {
    mesh,
    horizon: `#${low.getHexString()}`,
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
