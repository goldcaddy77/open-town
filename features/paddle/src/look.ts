// The first look of the two boats: a plain hull and a paddle made in code, no model files. The look is chosen
// later; what the rest of the feature needs from here is one group to place and one call to pose the paddle.
import { THREE } from "@opentown/engine";
import { BOATS, type BoatKind } from "./boats";

const COLOURS: Record<BoatKind, { hull: number; inside: number }> = {
  canoe: { hull: 0x8a5a33, inside: 0x5d3a1f },
  kayak: { hull: 0xd9902f, inside: 0x23323d },
};
const PADDLE_COLOUR = 0xe8e2d4;
/** How far the hull's top stands above the water, metres, and how deep its bottom is below it. */
const FREEBOARD_M = 0.22;
const DRAFT_M = 0.12;
/** The height of a canoe paddler's hands above the water, and of a kayak shaft's middle, metres. */
const CANOE_HANDS_M = 0.5;
const KAYAK_SHAFT_M = 0.6;
/** How far to the side of the canoe's centre line its paddle rests: outside the hull's edge at deck height. */
const CANOE_SIDE_M = 0.48;

/** The outline seen from above: pointed at both ends, widest in the middle. Its +y is the bow. */
function outline(lengthM: number, beamM: number, scale = 1): THREE.Shape {
  const shape = new THREE.Shape();
  const half = (lengthM * scale) / 2;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const y = -half + (2 * half * i) / steps;
    const x = ((beamM * scale) / 2) * (1 - (y / half) ** 2) ** 0.6;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = steps; i >= 0; i--) {
    const y = -half + (2 * half * i) / steps;
    shape.lineTo(-((beamM * scale) / 2) * (1 - (y / half) ** 2) ** 0.6, y);
  }
  return shape;
}

export interface BoatLook {
  /** Placed at the water line under the paddler, facing the way the bow points. */
  group: THREE.Group;
  /** Poses the paddle for the stroke: `phase` is 0 to 1 through it and `strokes` counts the ones done. */
  pose(phase: number, strokes: number): void;
  dispose(): void;
}

/** The hull and paddle of one boat. The group's origin is the paddler's seat at the water line; -z is the bow. */
export function buildBoatLook(kind: BoatKind): BoatLook {
  const spec = BOATS[kind];
  const colours = COLOURS[kind];
  const group = new THREE.Group();
  const hullMaterial = new THREE.MeshStandardMaterial({ color: colours.hull, roughness: 0.6 });
  const insideMaterial = new THREE.MeshStandardMaterial({ color: colours.inside, roughness: 0.8 });
  const paddleMaterial = new THREE.MeshStandardMaterial({ color: PADDLE_COLOUR, roughness: 0.5 });

  // The hull: the outline pushed up, laid flat. The shape's y (bow) ends up as -z, and its depth as up.
  const hull = new THREE.ExtrudeGeometry(outline(spec.lengthM, spec.beamM), {
    depth: FREEBOARD_M + DRAFT_M,
    bevelEnabled: false,
  });
  hull.rotateX(-Math.PI / 2);
  hull.translate(0, -DRAFT_M, 0);
  // What shows inside: the open canoe's floor, the kayak's cockpit, a smaller outline just above the top.
  const inner = new THREE.ShapeGeometry(outline(spec.lengthM, spec.beamM, kind === "canoe" ? 0.86 : 0.3));
  inner.rotateX(-Math.PI / 2);
  inner.translate(0, FREEBOARD_M + 0.003, 0);
  group.add(new THREE.Mesh(hull, hullMaterial), new THREE.Mesh(inner, insideMaterial));

  // The paddle: a shaft and a blade (two for a kayak) that swings from a point in front of the paddler's hands.
  const paddle = new THREE.Group();
  const shaftLength = kind === "kayak" ? 2.2 : 1.3;
  const shaft = new THREE.CylinderGeometry(0.02, 0.02, shaftLength, 8);
  const blade = new THREE.BoxGeometry(0.2, 0.5, 0.015);
  const blades = kind === "kayak" ? [1, -1] : [-1];
  paddle.add(new THREE.Mesh(shaft, paddleMaterial));
  for (const side of blades) {
    const b = new THREE.Mesh(blade, paddleMaterial);
    b.position.y = side * (shaftLength / 2 + 0.2);
    paddle.add(b);
  }
  // A kayak's shaft lies across the boat; a canoe's stands down into the water beside the hull, outside its edge.
  const swing = new THREE.Group();
  // It rests well ahead of the paddler, so it stands inside the view.
  swing.position.set(
    kind === "kayak" ? 0 : CANOE_SIDE_M,
    kind === "kayak" ? KAYAK_SHAFT_M : CANOE_HANDS_M,
    kind === "kayak" ? -1.3 : -1.5,
  );
  swing.add(paddle);
  group.add(swing);

  const pose = (phase: number, strokes: number) => {
    const s = Math.sin(phase * 2 * Math.PI);
    if (kind === "kayak") {
      // The shaft lies across the boat and tips to one side, then the other, with each stroke.
      const side = strokes % 2 === 0 ? 1 : -1;
      paddle.rotation.set(0, 0, Math.PI / 2 + side * 0.45 * s);
      paddle.position.set(0, 0, -0.1 * s);
    } else {
      // A canoe paddle stands beside the hull and swings back along the hull through the stroke.
      paddle.rotation.set(0.25 * s, 0, 0.12);
      paddle.position.set(0, -shaftLength / 2 + 0.1, -0.35 * s);
    }
  };
  pose(0.62, 0);

  return {
    group,
    pose,
    dispose() {
      for (const g of [hull, inner, shaft, blade]) g.dispose();
      for (const m of [hullMaterial, insideMaterial, paddleMaterial]) m.dispose();
    },
  };
}
