// The adapter between the town's parked cars and Open Cambridge's own cars (`viewer/vehicles.js` draws the bodies,
// `viewer/parked-cars.mjs` fills the spaces and picks the near ones; MIT, credited in NOTICE.md). Their files stay at
// their own paths and are loaded only when a car is near, so the opening download does not carry them. Their scene is in
// the survey's unit and ours is in metres: the rows are converted here, and the whole layer sits in a group scaled by
// `FOOT_M`, so what it draws lands in metres. The spaces are made by rule (`../parked.ts`), never read from a record.
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import type { ParkingRow } from "../parked";
import { THEIR_UNITS_PER_METRE } from "./water-material";

/** The body kinds their fill draws, and how much longer a kind is drawn than their shared body (as their traffic draws it). */
export const STRETCH: Readonly<Record<string, number>> = { sedan: 1, suv: 1.02, wagon: 0.98, van: 1.24 };
/** The most cars one draw holds on a phone and elsewhere, and how far they are drawn, metres. Theirs: a count and a range. */
export const PHONE = { cars: 22, rangeM: 210 * FOOT_M } as const;
export const DESKTOP = { cars: 50, rangeM: 350 * FOOT_M } as const;

interface TheirStreet {
  street: string;
  from: string;
  to: string;
  major: string;
  fill: number;
  points: [number, number][];
  along: number[];
  spaces: [number, number][];
}
interface TheirCar {
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
  kind: string;
  color: number;
}
interface TheirLayer {
  group: THREE.Group;
  update(x: number, y: number, visible: boolean, traffic?: unknown[]): boolean;
}
interface TheirTerrain {
  enabled: boolean;
  slopeAt(x: number, y: number): [number, number];
  elevationAt(x: number, y: number): number;
}
interface TheirTable {
  bits: string;
  spaces: number;
  shifts: number[];
}
export interface TheirCars {
  parkingLayer(
    scene: { add(o: THREE.Object3D): void },
    streets: TheirStreet[],
    terrain: TheirTerrain,
    phone: boolean,
    make: {
      paintwork(): THREE.Material;
      shape(kind: string, detailed: boolean): THREE.BufferGeometry;
      shading(count: number): THREE.InstancedMesh;
      table: TheirTable;
    },
  ): TheirLayer;
  curbInventory(
    streets: TheirStreet[],
    table: TheirTable,
  ): { within(x: number, y: number, range: number, limit: number): TheirCar[]; total: number };
  bodyGeometry(kind: string, detailed: boolean): THREE.BufferGeometry;
  PAINT_MARK: number;
}

let loading: Promise<TheirCars> | null = null;
let loaded: TheirCars | null = null;

/** Their modules, loaded once, the first time they are asked for. A separate chunk: nothing of them is in the opening download. */
export function loadTheirCars(): Promise<TheirCars> {
  loading ??= Promise.all([
    import("../../../viewer/parked-cars.mjs"),
    import("../../../viewer/vehicles.js"),
  ]).then(
    ([parked, vehicles]) => {
      loaded = { ...parked, ...vehicles } as unknown as TheirCars;
      return loaded;
    },
    (error: unknown) => {
      // Forget the failed attempt, so a later ask tries again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** Their modules when they have loaded already, else null. */
export const theirCarsIfLoaded = (): TheirCars | null => loaded;

/** The rows in their form: their unit, the line's arclength at each vertex, and every space as theirs. `fill` is the share of spaces taken. */
export function theirStreets(rows: readonly ParkingRow[], fill: number): TheirStreet[] {
  return rows.map((row) => {
    const points = row.line.map(
      ([e, n]) => [e * THEIR_UNITS_PER_METRE, n * THEIR_UNITS_PER_METRE] as [number, number],
    );
    const along = [0];
    for (let i = 1; i < points.length; i++)
      along.push(
        along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]),
      );
    return {
      street: row.id,
      from: row.side,
      to: "made up",
      major: "0",
      fill,
      points,
      along,
      spaces: row.spaces.map(([d, off]) => [d * THEIR_UNITS_PER_METRE, off * THEIR_UNITS_PER_METRE]),
    };
  });
}

/**
 * Their table of spaces for rows made by rule: every space counts (their clearance was worked out against a real curb, and
 * ours was worked out by `planParking`), takes a van (code 2) and is not shifted along the row.
 */
export function theirTable(streets: readonly TheirStreet[]): TheirTable {
  const spaces = streets.reduce((n, s) => n + s.spaces.length, 0);
  let packed = "";
  for (let i = 0; i < Math.ceil(spaces / 2); i++)
    packed += String.fromCharCode(2 * i + 1 < spaces ? 0x22 : 0x02);
  return { bits: btoa(packed), spaces, shifts: [0] };
}

/** A car that stands in the town, in metres: its middle, the direction its front faces, and the body's length and width. */
export interface ParkedCar {
  e: number;
  n: number;
  dx: number;
  dy: number;
  lengthM: number;
  widthM: number;
  kind: string;
}

/** Every car the fill puts in the rows: the same cars every time for the same rows and fill. */
export function parkedCarsIn(theirs: TheirCars, rows: readonly ParkingRow[], fill: number): ParkedCar[] {
  if (!rows.length || !(fill > 0)) return [];
  const streets = theirStreets(rows, fill);
  const inventory = theirs.curbInventory(streets, theirTable(streets));
  const all = streets.flatMap((s) => s.points);
  const [lo, hi] = [
    [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))],
    [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))],
  ] as const;
  const radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 2 + 100;
  return inventory
    .within((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, radius, Number.POSITIVE_INFINITY)
    .map((c) => ({
      e: c.x * FOOT_M,
      n: c.y * FOOT_M,
      dx: c.dx,
      dy: c.dy,
      lengthM: c.size * FOOT_M,
      widthM: 7 * FOOT_M,
      kind: c.kind,
    }));
}

/** The paint of a body: their colour for the part that takes a car's own paint, fading by dither when a car is far. */
function paintwork(): THREE.Material {
  const material = new THREE.MeshPhongMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    shininess: 56,
    specular: 0x43444a,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute float part; attribute vec4 tint; varying float vFade;\n${shader.vertexShader.replace(
      "#include <color_vertex>",
      "#include <color_vertex>\nif (part > .5 && part < 1.5) vColor.rgb = tint.rgb;\nvFade = tint.a;",
    )}`;
    shader.fragmentShader = `varying float vFade;\n${shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      "if (vFade < .999 && fract(52.982*fract(dot(gl_FragCoord.xy, vec2(.06711056,.00583715)))) > vFade) discard;\n#include <opaque_fragment>",
    )}`;
  };
  return material;
}

/** A body of one kind with the part of each vertex marked (paint is 1, glass 2) and its length drawn as their traffic draws it. */
function bodyOf(theirs: TheirCars, kind: string, detailed: boolean): THREE.BufferGeometry {
  const g = theirs.bodyGeometry(kind, detailed);
  const colors = g.getAttribute("color");
  const part = new Float32Array(colors.count);
  const color = new THREE.Color();
  for (let i = 0; i < colors.count; i++) {
    const hex = color.fromBufferAttribute(colors, i).getHex();
    part[i] = hex === theirs.PAINT_MARK ? 1 : [0x243e4a, 0x324854, 0x344f60, 0x517382].includes(hex) ? 2 : 0;
  }
  g.setAttribute("part", new THREE.BufferAttribute(part, 1));
  const stretch = STRETCH[kind] ?? 1;
  g.scale(1, 1, stretch);
  const hub = g.getAttribute("hub");
  if (hub) for (let i = 0; i < hub.count; i++) hub.setY(i, hub.getY(i) * stretch);
  return g;
}

/** Soft shade under each car, so the cars need not redraw the town's shadows. */
function shading(count: number): THREE.InstancedMesh {
  const shade = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      vertexShader:
        "varying vec2 at; varying float fade; void main(){at=uv;fade=instanceColor.r;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}",
      fragmentShader:
        "varying vec2 at; varying float fade; void main(){vec2 d=abs(at-.5)*2.;gl_FragColor=vec4(.02,.024,.03,.6*fade*(1.-smoothstep(.55,1.,d.x))*(1.-smoothstep(.8,1.,d.y)));}",
    }),
    count,
  );
  shade.frustumCulled = false;
  shade.raycast = () => {};
  shade.setColorAt(0, new THREE.Color(1, 1, 1));
  return shade;
}

/** Their ground, as their layer asks it: heights and slopes in their unit, worked from the road's height in metres. */
function groundOf(heightAt: (e: number, n: number) => number): TheirTerrain {
  const step = 0.3;
  return {
    enabled: true,
    elevationAt: (x, y) => heightAt(x * FOOT_M, y * FOOT_M) * THEIR_UNITS_PER_METRE,
    slopeAt: (x, y) => {
      const [e, n] = [x * FOOT_M, y * FOOT_M];
      return [
        (heightAt(e + step, n) - heightAt(e - step, n)) / (2 * step),
        (heightAt(e, n + step) - heightAt(e, n - step)) / (2 * step),
      ];
    },
  };
}

/** How far from a row a car is worth loading their code for, metres. */
const WAKE_M = 400;

/**
 * The parked cars of one layer: a group in metres that holds nothing until a camera comes near a row, then asks for their
 * modules, and draws the cars nearest the camera (at most `cars` of them, none beyond `rangeM`), one instanced draw for each
 * kind of body, and one more for the shade. Every car it draws is a made-up illustration.
 */
export class ParkedCars extends THREE.Group {
  private layer: TheirLayer | null = null;
  private asked = false;
  private arrived = false;
  private readonly lo: [number, number];
  private readonly hi: [number, number];
  private readonly seen = new THREE.Vector3();

  constructor(
    readonly rows: readonly ParkingRow[],
    private readonly fill: number,
    private readonly lowPower: boolean,
    private readonly heightAt: (e: number, n: number) => number,
  ) {
    super();
    this.name = "parked cars";
    this.scale.setScalar(FOOT_M);
    const all = rows.flatMap((r) => r.line);
    this.lo = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))];
    this.hi = [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  }

  /** The most cars drawn at once, and the farthest, for this screen. */
  get limits(): { cars: number; rangeM: number } {
    return this.lowPower ? PHONE : DESKTOP;
  }

  private ready(theirs: TheirCars): TheirLayer {
    const streets = theirStreets(this.rows, this.fill);
    // Their layer reads the fill of each street and the table of spaces; its own group goes in this one.
    return theirs.parkingLayer(this, streets, groundOf(this.heightAt), this.lowPower, {
      paintwork,
      shape: (kind, detailed) => bodyOf(theirs, kind, detailed),
      shading,
      table: theirTable(streets),
    });
  }

  /** Takes what this group made out of the scene's memory: the bodies, the shade and the paint. */
  override dispose(): void {
    this.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose?.();
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m?.dispose?.();
    });
    this.clear();
  }

  /** Whether the camera is within reach of the rows (so their code is worth loading), and where it is in their unit. */
  private reach(camera: THREE.Camera): THREE.Vector3 | null {
    if (!this.rows.length || !(this.fill > 0)) return null;
    this.updateWorldMatrix(true, false);
    camera.getWorldPosition(this.seen);
    const local = this.worldToLocal(this.seen);
    const [e, n] = [local.x * FOOT_M, -local.z * FOOT_M];
    const near =
      e >= this.lo[0] - WAKE_M &&
      e <= this.hi[0] + WAKE_M &&
      n >= this.lo[1] - WAKE_M &&
      n <= this.hi[1] + WAKE_M;
    return near ? local : null;
  }

  /** For a proof render, which never runs the frame loop: brings their code in when the camera is near, and draws the cars. */
  async settle(camera: THREE.Camera): Promise<void> {
    if (!this.reach(camera)) return;
    try {
      await loadTheirCars();
    } catch (error) {
      console.warn("the parked cars' module did not load for a proof render", error);
      return;
    }
    this.refresh(camera);
  }

  /** Draws the cars near the camera; true when what is drawn changed. Loads their modules the first time a camera is near. */
  refresh(camera: THREE.Camera): boolean {
    const local = this.reach(camera);
    if (!local) return false;
    const theirs = theirCarsIfLoaded();
    if (!theirs) {
      if (!this.asked) {
        this.asked = true;
        loadTheirCars().then(
          () => {
            this.arrived = true;
          },
          (error: unknown) => {
            console.warn("the parked cars' module did not load", error);
            this.asked = false;
          },
        );
      }
      return false;
    }
    this.layer ??= this.ready(theirs);
    const changed = this.layer.update(local.x, -local.z, true);
    const first = this.arrived;
    this.arrived = false;
    return changed || first;
  }
}

/** One square's hold on the cars it owns. */
export class FleetHold {
  constructor(
    private readonly fleet: ParkedFleet,
    /** The square's group: its cars are placed where this group is, and drawn while it is shown. */
    readonly anchor: THREE.Object3D,
    readonly rows: readonly ParkingRow[],
    readonly fill: number,
    readonly lowPower: boolean,
    readonly heightAt: (e: number, n: number) => number,
    readonly id: number,
    readonly box?: readonly [number, number, number, number],
  ) {}

  /** Lets go of the cars. Safe to call twice. */
  release(): void {
    this.fleet.drop(this);
  }
}

/**
 * The parked cars of every square the page shows, as one: a streamed town builds its squares one by one, but the limit of cars
 * (22 on a phone, 50 elsewhere) and one draw for each kind of body hold for the page, not for each square. The fleet keeps the
 * rows each square holds and, while the set of shown squares is the same, one `ParkedCars` over all of them.
 */
export class ParkedFleet {
  /** The group the cars stand in: it belongs in the scene for as long as the page draws streets. */
  readonly root = new THREE.Group();
  private readonly holds = new Set<FleetHold>();
  private cars: ParkedCars | null = null;
  private shownKey = "";
  private next = 0;
  private shownRows: ParkingRow[] = [];

  /** A square's hold on its cars; `anchor` says where the square is and whether it is shown. */
  hold(
    anchor: THREE.Object3D,
    rows: readonly ParkingRow[],
    fill: number,
    lowPower: boolean,
    heightAt: (e: number, n: number) => number,
    /** The square's box (west, south, east, north, metres): its cars stand inside it, and its ground is the one to ask. */
    box?: readonly [number, number, number, number],
  ): FleetHold {
    const hold = new FleetHold(this, anchor, rows, fill, lowPower, heightAt, this.next++, box);
    this.holds.add(hold);
    return hold;
  }

  /** @internal The hold lets go. */
  drop(hold: FleetHold): void {
    this.holds.delete(hold);
  }

  /** The rows of the squares shown at the last `sync`, in the scene's place. */
  get rows(): readonly ParkingRow[] {
    return this.shownRows;
  }

  /** The cars drawn now, or null when no square shows any. */
  get drawn(): ParkedCars | null {
    return this.cars;
  }

  /** Puts the cars of the shown squares (`isShown` says so of a square's group) where those squares are. True when that changed. */
  sync(isShown: (anchor: THREE.Object3D) => boolean): boolean {
    const shown: { hold: FleetHold; e: number; n: number }[] = [];
    for (const hold of this.holds) {
      if (!isShown(hold.anchor)) continue;
      hold.anchor.updateWorldMatrix(true, false);
      const m = hold.anchor.matrixWorld.elements;
      shown.push({ hold, e: m[12]!, n: -m[14]! });
    }
    const key = shown.map((s) => `${s.hold.id}@${s.e},${s.n}`).join(";");
    if (key === this.shownKey) return false;
    this.shownKey = key;
    if (this.cars) {
      this.cars.removeFromParent();
      this.cars.dispose();
      this.cars = null;
    }
    const first = shown[0];
    this.shownRows = first
      ? shown.flatMap(({ hold, e, n }) =>
          hold.rows.map((row) => ({
            ...row,
            line: row.line.map((p) => [p[0] + e, p[1] + n] as [number, number]),
          })),
        )
      : [];
    if (first) {
      // A car's height is asked of the square that owns it: its ground reaches no farther than its own and its neighbours'.
      const at = (e: number, n: number) => {
        const home =
          shown.find(
            ({ hold, e: oe, n: on }) =>
              hold.box &&
              e - oe >= hold.box[0] &&
              e - oe < hold.box[2] &&
              n - on >= hold.box[1] &&
              n - on < hold.box[3],
          ) ?? first;
        return home.hold.heightAt(e - home.e, n - home.n);
      };
      this.cars = new ParkedCars(this.shownRows, first.hold.fill, first.hold.lowPower, at);
      this.root.add(this.cars);
    }
    return true;
  }

  /** Draws the cars near the camera; true when what is drawn changed. */
  refresh(camera: THREE.Camera): boolean {
    return this.cars?.refresh(camera) ?? false;
  }

  /** For a proof render: brings their code in when the camera is near, and draws the cars. */
  async settle(camera: THREE.Camera, isShown: (anchor: THREE.Object3D) => boolean): Promise<void> {
    this.sync(isShown);
    await this.cars?.settle(camera);
  }
}
