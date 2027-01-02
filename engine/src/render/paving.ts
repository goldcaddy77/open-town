// The worn look of streets: stones, patches and cracks on the road, square slab joints on the sidewalk and a
// stone curb. It is shader only (no triangle is added) and every pattern is anchored to the ground (the crack
// lookup tile repeats about every 18 m, so each stretch of road reads its own part of it). Ported from Open Cambridge
// (MIT License, credited in NOTICE.md; the road is theirs from Boston Drive, see viewer/BOSTON-DRIVE-LICENSE): the grain tile from `viewer/paving-grain.mjs`, the road from
// `viewer/avenue-asphalt.mjs`, the slabs from `viewer/paving-stone.mjs`
// and the curb from its granite, read at commit `fca54b05`. Its lane layout, drains, grates, paint and leaf
// litter are not ported: they are surveyed items of that town.
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { addShaderPatch } from "./shared";

const SIZE = 512;
const MASK = SIZE - 1;
const clip = (x: number) => Math.max(0, Math.min(255, Math.round(x)));

/**
 * One data tile: R crushed stone, G uncorrelated grains, B binder, A narrow tar-filled fissures. Everything wraps
 * across the tile's edges, so it repeats without a seam. Its bytes are the same for the same seed.
 */
export function pavingPixels(seedStart = 14091): Uint8Array {
  let seed = seedStart;
  const bytes = new Uint8Array(SIZE * SIZE * 4);
  const index = (x: number, y: number) => ((y & MASK) * SIZE + (x & MASK)) * 4;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let j = 0; j < bytes.length; j += 4) {
    bytes[j] = clip(115 + (rand() - 0.5) * 112);
    bytes[j + 1] = rand() * 256;
  }
  // Chipped, mixed-size aggregate with contrasting light and dark lips.
  for (let i = 0; i < 34000; ++i) {
    const a = rand() * SIZE;
    const b = rand() * SIZE;
    const r = 0.67 + rand() ** 4 * 2.6;
    const t = r * (0.54 + 0.48 * rand());
    const hue = 48 + rand() ** 1.3 * 195;
    const skew = rand() - 0.5;
    for (let y = Math.floor(b - t); y <= b + t; y++) {
      for (let x = Math.floor(a - r * 1.5); x <= a + r * 1.5; x++) {
        const v = (y - b) / t;
        const u = (x - a) / r + v * skew;
        const d = Math.max(Math.abs(u), Math.abs(v), (Math.abs(u) + Math.abs(v)) * 0.68);
        if (d >= 1) continue;
        const j = index(x, y);
        bytes[j] = clip(bytes[j]! * 0.25 + hue * 0.75 + (v - u) * 31);
      }
    }
  }
  // The noise channel is a lattice for the finer binder.
  const value = (x: number, y: number, width: number) => {
    const a = x - (x % width);
    const b = y - (y % width);
    let u = (x - a) / width;
    let v = (y - b) / width;
    u = u * (u * (3 - 2 * u));
    v = v * (v * (3 - 2 * v));
    const row = (k: number) => bytes[index(a, k) + 1]! * (1 - u) + bytes[index(a + width, k) + 1]! * u;
    return row(b) * (1 - v) + row(b + width) * v - 128;
  };
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++)
      bytes[index(x, y) + 2] = clip(
        128 + 0.77 * value(x, y, 32) + 0.49 * value(x, y, 8) + 0.34 * value(x, y, 2),
      );
  // A few branching, tapering cracks, each keeping its direction through a bend.
  const branch = (x: number, y: number, start: number, n: number, width: number, split: boolean): void => {
    let angle = start;
    for (let i = 0; i < n; i++) {
      if (i % 7 === 0) angle = start + (rand() - 0.5) * 1.45;
      const theta = angle + (rand() - 0.5) * 1.55;
      x += Math.cos(theta) * 0.72;
      y += Math.sin(theta) * 0.72;
      const thickness = width * (0.46 + 0.68 * Math.sin((Math.PI * i) / n));
      for (let b = Math.floor(y) - 1; b <= y + 2; b++) {
        for (let a = Math.floor(x) - 1; a <= x + 2; a++) {
          const k = index(a, b) + 3;
          const falloff = 1 / (1 + ((a - x) ** 2 + (b - y) ** 2) / (thickness * thickness));
          bytes[k] = Math.max(bytes[k]!, clip(291 * falloff * Math.min(1, (n - i) / 11, (i + 1) / 6)));
        }
      }
      if (split && rand() < 0.018)
        branch(x, y, angle + (rand() < 0.5 ? -1 : 1), 27 + rand() * 84, width * 0.68, false);
    }
  };
  for (let i = 0; i < 21; i++)
    branch(rand() * SIZE, rand() * SIZE, Math.PI * rand(), 70 + rand() * 195, 0.31 + rand() * 0.64, true);
  return bytes;
}

let tile: THREE.DataTexture | undefined;
/** The one grain tile the road, sidewalk and curb share: 512 x 512 x 4 bytes and its mip chain, about 1.4 MB. */
export function pavingGrain(): THREE.DataTexture {
  if (!tile) {
    tile = new THREE.DataTexture(pavingPixels(), SIZE, SIZE);
    tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
    tile.magFilter = THREE.LinearFilter;
    tile.minFilter = THREE.LinearMipmapLinearFilter;
    tile.generateMipmaps = true;
    tile.anisotropy = 4;
    tile.needsUpdate = true;
  }
  return tile;
}

// The ported code measures in its own unit, 0.3048 m: the shader divides the ground's metres by it before any lookup.
const GLSL = `
uniform sampler2D pvBed;
float pvHash(vec2 p){
  vec3 a = fract(p.xyx*vec3(.1031,.103,.0973));
  a += dot(a,a.yzx+33.33);
  return fract((a.x+a.y)*a.z);
}
// Staggered repair patches, each cut at its own angle, with a dark tar line round its edge.
vec2 pvCut(vec2 p, float chip, float aa) {
  vec2 q = p/25.;
  q.x += floor(q.y)*.373;
  vec2 id = floor(q);
  vec2 a = vec2(pvHash(id),pvHash(id+vec2(113.,17.)));
  vec2 b = vec2(pvHash(id+vec2(27.,45.)),pvHash(id+vec2(42.,96.)));
  vec2 local = (fract(q)-.5)*25.+(a-.5)*6.;
  vec2 axis = normalize(vec2(b.y-.5,max(.04,b.x-.32)));
  local = mat2(axis.x,-axis.y,axis.y,axis.x)*local;
  vec2 halfSpan = vec2(2.7+5.2*a.y,1.16+1.78*b.x);
  vec2 edge = abs(local) - halfSpan;
  float sd = max(edge.x,edge.y)+chip;
  float amount = smoothstep(.63,.85,a.x);
  float tar = 1.-smoothstep(.028,.094+aa,abs(sd));
  return amount*vec2(1.-smoothstep(-aa,aa,sd),tar*(1.-smoothstep(.045,.46,aa)));
}
// The tile's cracks, never the same twice down a street: each stretch of about 47 reads its own part of the tile, at its own angle
// and size, and a crack tapers out where its stretch ends. The tile is read with the ground's own gradients, so no seam shows.
// Each stretch turns round its own middle, and its picks are whole steps of a hash: two machines round the last digits
// differently, and a turn round the town's far origin would make another crack of that.
float pvPick(vec2 id, vec2 salt, float steps) { return floor(pvHash(id+salt)*steps)/steps; }
float pvCracks(vec2 p, vec2 bend) {
  vec2 q = mat2(.93,.37,-.37,.93)*p/47.;
  vec2 id = floor(q);
  vec2 f = fract(q);
  float inner = min(min(f.x,1.-f.x),min(f.y,1.-f.y));
  float turn = 6.2832*pvPick(id,vec2(61.,8.),16.);
  float size = .0171*47.*(.8+.5*pvPick(id,vec2(37.,52.),8.));
  mat2 own = size*mat2(cos(turn),sin(turn),-sin(turn),cos(turn));
  if (pvPick(id,vec2(83.,29.),2.) > .25) own = mat2(own[0].yx,own[1].yx);
  vec2 from = vec2(pvPick(id,vec2(5.,31.),32.),pvPick(id,vec2(19.,73.),32.));
  return textureGrad(pvBed,own*(f-.5)+from+bend*.011,own*dFdx(q),own*dFdy(q)).a*smoothstep(0.,.06,inner);
}
vec3 pvAsphalt(vec2 p, float farFt) {
  float pixel = length(fwidth(p));
  float aa = clamp(.37*pixel,.009,.42);
  float nearFt = 1.-smoothstep(110.,330.,farFt);
  vec4 pebble = texture2D(pvBed,mat2(.076,-.047,.047,.076)*p);
  vec4 grit = texture2D(pvBed,mat2(.031,.022,-.022,.031)*p);
  vec4 wide = texture2D(pvBed,p*.00414);
  vec4 cloud = texture2D(pvBed,p*.00129);
  float age = clamp(.42+(cloud.b-.5)*1.43+.46*(wide.b-.5),0.,1.);
  float chip = (pebble.g-.5)*.084 + (grit.b-.5)*.18;
  vec2 cuts = pvCut(p, chip, aa);
  float hairline = pvCracks(p, wide.rg-.5);
  hairline = smoothstep(.175,.773,hairline+chip*.64);
  float pitch = max(cuts.y,hairline*smoothstep(.09,.52,age)*(1.-cuts.x));
  float fine = 1.-smoothstep(.055,.41,pixel);
  float stones = (pebble.r-.47)*(1.+.16*fine) + (pebble.g-.5)*(.12+.16*fine)
               + (grit.r-.47)*.32 + (grit.b-.5)*(.065+.125*fine);
  vec3 old = vec3(.193,.18,.161);
  vec3 fresh = vec3(.081,.084,.09);
  vec3 binder = mix(fresh,old,age);
  binder *= 1. + .29*(wide.b-.5) + .17*(cloud.r-.47);
  binder = mix(binder, fresh*(.76+.56*wide.b),cuts.x*.85);
  binder *= 1.+stones;
  binder = mix(binder,vec3(.032,.029,.028)*(.71+grit.r),.84*pitch*nearFt);
  return max(vec3(.0034),binder);
}
// A sidewalk of slabs: \`grid\` counts slabs along and across the street, so the joints lie square to it.
vec3 pvConcrete(vec2 p, vec2 grid) {
  vec2 f = fract(grid);
  vec2 dist = min(f,1.-f)*5.;
  float joint = min(dist.x,dist.y);
  float aa = clamp(length(fwidth(p))*.39,.007,.19);
  float near = 1.-smoothstep(.07,.51,length(fwidth(p)));
  vec4 sand = texture2D(pvBed,p*.109);
  vec4 haze = texture2D(pvBed,p*.019);
  vec4 bloom = texture2D(pvBed,p*.0037);
  float slab = pvHash(floor(grid));
  vec3 tone = mix(vec3(.439,.428,.400),vec3(.604,.555,.474),.16+.73*slab);
  float age = .34*(bloom.b-.5) + .28*(haze.b-.5);
  float broom = texture2D(pvBed,grid*vec2(.016,.39)).g-.5;
  joint += .018*(sand.g-.5) + .008*(haze.g-.5);
  float edge = 1.-smoothstep(.105,.155+aa,joint);
  float cut = 1.-smoothstep(.011,.024+aa,joint);
  float lip = smoothstep(.015,.038+aa,joint)*(1.-smoothstep(.049,.078+aa,joint));
  float cracks = haze.a*smoothstep(.53,.93,bloom.b+slab*.27);
  tone *= 1.+age+.31*(sand.r-.475)+near*(broom*.124 - cracks*.54);
  tone *= 1. + near*(edge*.061 + lip*.126 - cut*.75);
  return tone;
}
// A stone curb: blocks of about 2 m, each a little lighter or darker, with a dark joint between them.
vec3 pvGranite(vec3 base, vec2 p, float s) {
  float aa = clamp(fwidth(s)*.48,.006,.36);
  vec4 mineral = texture2D(pvBed,p*.13);
  float edge = abs(fract(s/6.85)-.5)*6.85;
  float joint = 1.-smoothstep(.012,.051+aa,edge + .018*(mineral.g-.5));
  float stain = texture2D(pvBed,p*.029).b;
  float tone = pvHash(vec2(floor(s/6.85+.5),71.));
  return base * (1.+.72*(mineral.r-.47)+.23*(mineral.g-.5)+.22*(tone-.5)+.24*(stain-.5))
              * (1.-.69*joint*(1.-smoothstep(.1,.42,aa)));
}
`;

export type PavingSurface = "road" | "sidewalk" | "curb";

/** What each surface does to the colour three.js worked out, as GLSL run after `color_fragment`. */
const COLOUR: Record<PavingSurface, string> = {
  road: `
    float pvFar = length(vViewPosition)/${FOOT_M};
    diffuseColor.rgb = mix(diffuseColor.rgb, pvAsphalt(pvFeet,pvFar), (1.-smoothstep(255.,550.,pvFar))*.97);`,
  // The strip's uv counts 1.5 m slabs along and across the street.
  sidewalk: `
    diffuseColor.rgb = pvConcrete(pvFeet, pvStripUv);`,
  // The strip's uv is in metres along the curb; a face with no along (0, 0) has no joint. An upright face takes its grain
  // from the way along and the height: the ground's position alone would stretch it into streaks.
  curb: `
    vec3 pvOut = normalize(cross(dFdx(pvGround), dFdy(pvGround)));
    float pvAlong = pvStripUv.x != 0. ? pvStripUv.x : dot(pvGround.xz, normalize(vec2(-pvOut.z, pvOut.x) + 1e-5));
    vec2 pvStone = abs(pvOut.y) < .5 ? vec2(pvAlong, pvGround.y)/${FOOT_M} : pvFeet;
    diffuseColor.rgb = pvGranite(diffuseColor.rgb, pvStone, pvStripUv.x/${FOOT_M});`,
};

/** Gives a ribbon material the worn look of its surface. Changes no geometry; the grain tile is made on first use. */
export function wearPaving<M extends THREE.Material>(material: M, surface: PavingSurface): M {
  return addShaderPatch(material, `paving-${surface}`, (sh) => {
    sh.uniforms.pvBed = { value: pavingGrain() };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 pvGround;\nvarying vec2 pvStripUv;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\npvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;\npvStripUv = uv;",
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `varying vec3 pvGround;\nvarying vec2 pvStripUv;\n${GLSL}\nvoid main() {`)
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>\n  vec2 pvFeet = pvGround.xz/${FOOT_M};${COLOUR[surface]}`,
      );
  });
}
