// Window glass with depth: a close pane shows a small generic room behind it that slides as the camera moves, and
// reflects the sky as the view turns along the wall. Everything is per pixel in the fragment shader of the part
// material: no triangle is added. The room and the glass follow the interior mapping of Open Cambridge
// (`viewer/rooms.js`, `viewer/window-sky.js`, MIT, credited in NOTICE.md); the code is ported, none of its data is.
// Rooms are made by rule from the pane's place on the wall, so no room is the picture of a real home.
import * as THREE from "three";
import { addShaderPatch } from "./shared";

/** Room units in a metre: the room is drawn in the units it was made in. */
export const ROOM_UNITS_PER_M = 3.28084;
/** Rooms are shown out to this distance from the camera (metres); past it the glass is today's flat pane. */
export const ROOM_REACH_M = 45;
/** On a phone the reach is shorter, and the room has no furniture: far windows keep the cheap glass. */
export const ROOM_REACH_PHONE_M = 18;
/** The rooms fade into the flat glass over this last share of the reach. */
export const ROOM_FADE = 0.25;
/** A room reaches this far past the pane's sides (metres), and is at least this wide each side of its middle. */
export const ROOM_MARGIN_M = 0.6;
export const ROOM_MIN_HALF_WIDTH_M = 1.6;
/** A room is this tall (metres), or the pane's head plus `ROOM_HEAD_M`, whichever is more. */
export const ROOM_STOREY_M = 2.6;
export const ROOM_HEAD_M = 0.35;

export type GlassLook = "room" | "flat";

/** Which glass a pane at `distanceM` from the camera gets. */
export const glassLook = (distanceM: number, lowPower: boolean): GlassLook =>
  distanceM < (lowPower ? ROOM_REACH_PHONE_M : ROOM_REACH_M) ? "room" : "flat";

const hash = (n: number) => {
  const s = Math.sin(n * 12.9898 + 4.1414) * 43758.5453;
  return s - Math.floor(s);
};

/** The four fixed choices of a room, from its seed (the same hash the shader uses). */
export const roomDice = (seed: number): [number, number, number, number] => [
  hash(seed),
  hash(seed + 1.7),
  hash(seed + 3.1),
  hash(seed + 5.3),
];

/** Depth of the room behind the glass in room units, from its first choice. */
export const roomDepthUnits = (seed: number) => 9.5 + 3 * roomDice(seed)[0];

/** What a pane says of itself (`Pane` in `house/mesh`): half its width and height and its sill height, metres. */
export interface PaneSize {
  halfW: number;
  halfH: number;
  sill: number;
  seed: number;
}

/** The room behind a pane, in room units, with the pane's own rectangle in it: a CPU mirror of what the shader works out. */
export function roomOf(pane: PaneSize) {
  const U = ROOM_UNITS_PER_M;
  return {
    widthUnits: 2 * Math.max(pane.halfW + ROOM_MARGIN_M, ROOM_MIN_HALF_WIDTH_M) * U,
    heightUnits: Math.max(ROOM_STOREY_M, pane.sill + 2 * pane.halfH + ROOM_HEAD_M) * U,
    /** Centre along the wall, centre height, width, height. */
    rect: [0, (pane.sill + pane.halfH) * U, 2 * pane.halfW * U, 2 * pane.halfH * U] as const,
  };
}

/**
 * Where the eye ray through a point of a pane meets the room's walls, in the room's own units: a CPU mirror of the box hit
 * in the shader, so a test can move the camera and see the room slide. `at` is the point on the glass in metres from the
 * pane's middle (`s` along the wall, `y` up), `ray` the ray from the eye in metres (`s` along the wall, `y` up, `z` into the wall).
 */
export function roomHit(
  pane: PaneSize,
  at: { s: number; y: number },
  ray: { s: number; y: number; z: number },
): { x: number; y: number; z: number } {
  const U = ROOM_UNITS_PER_M;
  const { widthUnits, heightUnits } = roomOf(pane);
  const W = widthUnits / 2;
  const D = roomDepthUnits(pane.seed);
  const dx = Math.abs(ray.s) < 1e-3 ? 1e-3 : ray.s;
  const dy = Math.abs(ray.y) < 1e-3 ? 1e-3 : ray.y;
  const dz = Math.max(Math.abs(ray.z), 1e-2);
  const px = Math.min(W - 0.02, Math.max(0.02 - W, at.s * U));
  const py = Math.min(heightUnits - 0.02, Math.max(0.02, (at.y + pane.sill + pane.halfH) * U));
  const t = Math.min(((dx > 0 ? W : -W) - px) / dx, ((dy > 0 ? heightUnits : 0) - py) / dy, D / dz);
  return { x: px + dx * t, y: py + dy * t, z: dz * t };
}

/** The share of a house's windows that are lit at night: some, never most. */
export const NIGHT_LIT_SHARE = 0.3;

const keyHash = (key: string): number => {
  // FNV-1a over the key's characters, then folded to 0..1.
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return ((h >>> 0) % 100003) / 100003;
};

/**
 * Whether a window shows a lit room at night: a fixed function of the house's key and the pane's own seed, so the same
 * house shows the same windows lit on every visit. It is drawn for the look of the street only: it says nothing of
 * whether anyone is home, and no record, label or panel reads it.
 */
export const windowLitAtNight = (houseKey: string, paneSeed: number): boolean =>
  hash(keyHash(houseKey) * 977 + paneSeed) < NIGHT_LIT_SHARE;

/** The share of the sky the glass reflects head on, and the most it adds when the view runs along the wall. */
export const SKY_HEAD_ON = 0.018;
export const SKY_GRAZING = 0.42;

/** How much of the sky the glass reflects, 0..1: little head on, more as the view turns along the wall. */
export const skyShare = (cosIncidence: number) => {
  const fresnel = (1 - Math.min(1, Math.max(0, cosIncidence))) ** 4;
  return SKY_HEAD_ON + SKY_GRAZING * fresnel;
};

/** Uniforms the sky colours and the light in the rooms ride on; `setWindowSky` writes them, one object for every pane. */
export const windowSky = {
  high: { value: new THREE.Vector3(0.35, 0.55, 0.9) },
  low: { value: new THREE.Vector3(0.75, 0.82, 0.9) },
  towardSun: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
  day: { value: 1 },
  glow: { value: 0 },
};

/** What the glass reflects and how its rooms are lit, for the town's setting. */
export interface WindowSkyLook {
  high: [number, number, number];
  low: [number, number, number];
  towardSun: [number, number, number];
  day: number;
  glow: number;
}

/**
 * The glass's look for day or night. By day: the daylit sky and no lamps. At night: the same dark blue the scene's
 * background is (`horizon`), a little brighter overhead, daylight out of the rooms and the lamps on.
 * `sunDir` is where the sun (or the moon) stands, any length.
 */
export function windowSkyFor(
  dark: boolean,
  sunDir: [number, number, number],
  horizon?: THREE.ColorRepresentation,
): WindowSkyLook {
  const n = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
  const towardSun: [number, number, number] = [sunDir[0] / n, sunDir[1] / n, sunDir[2] / n];
  if (!dark) {
    const low = horizon ? new THREE.Color(horizon) : null;
    return {
      high: [0.35, 0.55, 0.9],
      low: low ? [low.r, low.g, low.b] : [0.75, 0.82, 0.9],
      towardSun,
      day: 1,
      glow: 0,
    };
  }
  const night = new THREE.Color(horizon ?? "#18233d");
  return {
    high: [night.r * 1.3, night.g * 1.3, night.b * 1.3],
    low: [night.r, night.g, night.b],
    towardSun,
    day: 0,
    glow: 1,
  };
}

/** Writes a look into the uniforms every glass shares. */
export function setWindowSky(look: WindowSkyLook, sky: typeof windowSky = windowSky) {
  sky.high.value.set(...look.high);
  sky.low.value.set(...look.low);
  sky.towardSun.value.set(...look.towardSun);
  sky.day.value = look.day;
  sky.glow.value = look.glow;
}

const f = (n: number) => n.toFixed(5);

// Ported from `viewer/rooms.js`: the home room (walls, floor, ceiling, doorway, baseboard, a sofa and lamp), its light,
// and the shade the frame throws on the glass. Shops and offices, the curtains and blinds, and direct sunlight in the
// room are left out.
const ROOM = /* glsl */ `
float wgHash(float n){ return fract(sin(n*12.9898+4.1414)*43758.5453); }
vec4 wgDice(float seed){ return vec4(wgHash(seed),wgHash(seed+1.7),wgHash(seed+3.1),wgHash(seed+5.3)); }
float wgBox(vec2 p, vec2 a, vec2 b, float s){
  vec2 q = smoothstep(a-s,a+s,p)*(1.-smoothstep(b-s,b+s,p));
  return q.x*q.y;
}
vec3 wgGoods(float n){
  return n<.22 ? vec3(.52,.17,.09) : n<.42 ? vec3(.66,.56,.38) : n<.58 ? vec3(.17,.27,.18)
    : n<.74 ? vec3(.62,.39,.11) : n<.88 ? vec3(.12,.21,.30) : vec3(.70,.66,.58);
}
vec3 wgRoom(vec2 p, vec3 d, vec2 size, float seed, vec4 pane, float day, float glow, float nightLit, bool lite){
  float W = size.x*.5, H = size.y;
  vec4 dice = wgDice(seed);
  float a = dice.x, b = dice.y, c = dice.z, e = dice.w;
  float D = 9.5+3.*a;
  float px = length(d)*.0011, soft = px+.015, far = smoothstep(.08,.34,px);
  d = vec3(abs(d.x)<1e-3 ? 1e-3 : d.x, abs(d.y)<1e-3 ? 1e-3 : d.y, max(abs(d.z),1e-2));
  p = vec2(clamp(p.x,.02-W,W-.02),clamp(p.y,.02,H-.02));
  float tx = ((d.x>0. ? W : -W)-p.x)/d.x, ty = ((d.y>0. ? H : 0.)-p.y)/d.y, tz = D/d.z;
  float t = min(tx,min(ty,tz));
  vec3 q = vec3(p,0.)+d*t;
  bool back = t==tz, flat_ = t==ty;
  vec3 paint = a<.26 ? vec3(.62,.51,.35) : a<.46 ? vec3(.44,.43,.32) : a<.62 ? vec3(.28,.37,.45) : a<.8 ? vec3(.58,.33,.23) : vec3(.62,.56,.46);
  vec3 col, glowing = vec3(0.);
  float lit = mix(step(.72, b), nightLit, glow);
  if (flat_) {
    if (d.y>0.) col = vec3(.60,.56,.48);
    else {
      float board = fract(q.x*1.35);
      col = vec3(.36,.20,.10)*mix(.84+.16*smoothstep(.0,.09,board)*(1.-smoothstep(.93,1.,board)),.96,far);
      vec2 r = (q.xz-vec2(0.,D*.45))/vec2(W*.72,D*.3);
      col = mix(col,wgGoods(c)*.8,step(dot(r,r),1.));
    }
  } else {
    float s = back ? q.x : q.z;
    col = paint*(back ? 1. : .78);
    col = mix(col,mix(paint*.62,vec3(.66,.61,.52),.55),step(q.y,.55)); // baseboard
    if (back) {
      float px0 = (c-.5)*W;
      col = mix(col,vec3(.62,.55,.42),wgBox(q.xy,vec2(px0-1.25,4.5),vec2(px0+1.25,6.7),soft));
      col = mix(col,wgGoods(e)*.8,wgBox(q.xy,vec2(px0-1.02,4.73),vec2(px0+1.02,6.47),soft));
    } else {
      // An inner doorway on the side wall is the strongest cue as it swings past.
      col = mix(col,vec3(.60,.54,.44),wgBox(vec2(q.z,q.y),vec2(D*.52,0.),vec2(D*.52+3.4,7.1),soft));
      col = mix(col,vec3(.06,.05,.05),wgBox(vec2(q.z,q.y),vec2(D*.52+.3,0.),vec2(D*.52+3.1,6.8),soft));
    }
  }
  // Soft contact shade where the walls, floor and ceiling meet.
  vec3 gap = vec3(W-abs(q.x),min(q.y,H-q.y),D-q.z);
  float corner = gap.x+gap.y+gap.z-max(gap.x,max(gap.y,gap.z))-min(gap.x,min(gap.y,gap.z));
  col *= .42+.58*smoothstep(0.,1.9,corner);
  vec3 hit = q;
  if (!lite && px<.12) {
    // Sofa line, with a lamp standing beside it.
    float z1 = D*.62, t1 = z1/d.z;
    vec2 r = p+d.xy*t1;
    float sx = (e-.5)*W*.7, lx = sx+(c<.5 ? -1. : 1.)*min(W*.55,3.1);
    if (t1<t) {
      float seat = max(wgBox(r,vec2(sx-2.5,-1.),vec2(sx+2.5,2.75),.05+soft), wgBox(r,vec2(sx-2.95,-1.),vec2(sx+2.95,1.95),.1+soft));
      col = mix(col,wgGoods(fract(c*3.7))*.62,seat);
      hit = mix(hit,vec3(r,z1),step(.5,seat));
      float pole = wgBox(r,vec2(lx-.05,0.),vec2(lx+.05,4.9),soft*.6);
      col = mix(col,vec3(.08,.06,.05),pole*(1.-far));
      vec2 l = r-vec2(lx,5.25);
      float shade = wgBox(vec2(abs(l.x)+l.y*.32,l.y),vec2(-2.,-.55),vec2(.72,.55),soft);
      col = mix(col,vec3(.62,.52,.36),shade);
      glowing = mix(glowing,vec3(1.,.70,.36)*(.42+.85*glow)*lit,shade*lit);
      glowing += vec3(1.,.55,.22)*lit*(.03+.2*glow)*exp(-.75*length(l));
    }
  }
  // Daylight dies away from the window. Lamps carry the depth of the room after dusk.
  float reach = exp(-hit.z*.19);
  vec3 lampAt = vec3((e-.5)*W*.7+(c<.5 ? -1. : 1.)*min(W*.55,3.1),5.6,D*.56);
  vec3 away = hit-lampAt;
  float lamp = 1./(1.+.085*dot(away,away));
  vec3 light = day*vec3(.80,.96,1.08)*(.03+.24*reach)*.66*(flat_ && d.y>0. ? .42 : 1.)
    + vec3(1.,.52,.20)*lit*lamp*(.10+1.7*glow)
    + vec3(.10,.13,.20)*glow*.12;
  col = col*light+glowing;
  // The sash and head throw a shadow on the glass, setting the pane back into the wall.
  float top = pane.y+pane.w*.5-p.y, jamb = pane.z*.5-abs(p.x-pane.x);
  col *= mix(.34,1.,smoothstep(0.,.62,top))*mix(.55,1.,smoothstep(0.,.24,jamb));
  return col/(1.+.42*max(col.r,max(col.g,col.b)));
}
// Glass stays clear when faced head on. Sky arrives only as the view turns along the wall.
vec3 wgSky(vec3 dir, vec3 sunDir, vec3 high, vec3 low){
  float h = dir.y;
  vec3 col = mix(low,high,sqrt(clamp(h,0.,1.)));
  col = mix(col,low*.55,1.-smoothstep(-.25,0.,h));
  col += low*pow(max(dot(dir,sunDir),0.),8.)*.3;
  return max(col,vec3(0.));
}
vec3 wgGlass(vec3 inside, vec3 n, vec3 eye, vec3 sun, vec3 high, vec3 low){
  float F = pow(1.-max(dot(n,eye),0.),4.);
  inside *= vec3(.86,.98,.95);
  if (F<.008) return mix(inside,low*.3,${f(SKY_HEAD_ON)});
  vec3 ray = reflect(-eye,n);
  vec3 sky = wgSky(ray,sun,high,low)*mix(.20,.92,smoothstep(-.02,.26,ray.y));
  return mix(inside,sky,${f(SKY_HEAD_ON)}+${f(SKY_GRAZING)}*F);
}`;

const fragmentBody = (lowPower: boolean) => {
  const reach = lowPower ? ROOM_REACH_PHONE_M : ROOM_REACH_M;
  const U = f(ROOM_UNITS_PER_M);
  return `
  if (vWgSize.x > 0.0) {
    vec3 wgRay = vWgWorld - cameraPosition;
    float wgDist = length(wgRay);
    vec3 wgN = normalize(vWgNormal);
    float wgShow = 1.0 - smoothstep(${(reach * (1 - ROOM_FADE)).toFixed(1)}, ${reach.toFixed(1)}, wgDist);
    if (wgShow > 0.0 && abs(wgN.y) < 0.3) {
      vec3 wgEye = -wgRay / wgDist;
      if (dot(wgN, wgEye) < 0.0) wgN = -wgN;
      vec3 wgSide = normalize(cross(vec3(0.0, 1.0, 0.0), wgN) + vec3(1e-6, 0.0, 0.0));
      // The room belongs to this pane: its floor lies wgSill below the pane's lower edge, and it reaches past the pane's sides.
      float wgSill = vWgSize.w;
      float wgHalfW = max(vWgSize.x + ${f(ROOM_MARGIN_M)}, ${f(ROOM_MIN_HALF_WIDTH_M)});
      float wgHeight = max(${f(ROOM_STOREY_M)}, wgSill + 2.0 * vWgSize.y + ${f(ROOM_HEAD_M)});
      vec3 wgRel = vWgWorld - vWgMid;
      vec2 wgAt = vec2(dot(wgRel, wgSide), wgRel.y + wgSill + vWgSize.y) * ${U};
      vec4 wgPane = vec4(0.0, (wgSill + vWgSize.y) * ${U}, 2.0 * vWgSize.x * ${U}, 2.0 * vWgSize.y * ${U});
      vec3 wgInside = wgRoom(wgAt, vec3(dot(wgRay, wgSide), wgRay.y, dot(wgRay, wgN)) * ${U},
        vec2(2.0 * wgHalfW, wgHeight) * ${U}, vWgSize.z, wgPane, uWgDay, uWgGlow, vWgNight, ${lowPower ? "true" : "false"});
      vec3 wgOut = wgGlass(wgInside, wgN, wgEye, uWgSun, uWgHigh, uWgLow);
      outgoingLight = mix(outgoingLight, wgOut, wgShow);
    }
  }`;
};

/**
 * Patches a lit part material so its panes of glass (the triangles carrying `aPaneRel` and `aPaneSize`, see `house/mesh`)
 * show a room and the sky up close. Anything without a pane, whatever its colour, and far glass, and glass on a phone
 * beyond its shorter reach, is left as it was drawn.
 */
export function windowGlassMaterial<M extends THREE.Material>(
  material: M,
  lowPower: boolean,
  sky: typeof windowSky = windowSky,
): M {
  return addShaderPatch(material, `window-glass-${lowPower ? "phone" : "full"}`, (sh) => {
    Object.assign(sh.uniforms, {
      uWgHigh: sky.high,
      uWgLow: sky.low,
      uWgSun: sky.towardSun,
      uWgDay: sky.day,
      uWgGlow: sky.glow,
    });
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec3 aPaneRel;\nattribute vec4 aPaneSize;\nattribute float aPaneNight;\nvarying vec3 vWgWorld;\nvarying vec3 vWgNormal;\nflat varying vec3 vWgMid;\nflat varying vec4 vWgSize;\nflat varying float vWgNight;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n  vWgWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vWgNormal = normalize(mat3(modelMatrix) * objectNormal);\n  vWgMid = (modelMatrix * vec4(transformed + aPaneRel, 1.0)).xyz;\n  vWgSize = aPaneSize;\n  vWgNight = aPaneNight;",
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vWgWorld;
varying vec3 vWgNormal;
flat varying vec3 vWgMid;
flat varying vec4 vWgSize;
flat varying float vWgNight;
uniform vec3 uWgHigh; uniform vec3 uWgLow; uniform vec3 uWgSun; uniform float uWgDay; uniform float uWgGlow;
${ROOM}`,
      )
      .replace("#include <opaque_fragment>", `${fragmentBody(lowPower)}\n  #include <opaque_fragment>`);
  });
}
