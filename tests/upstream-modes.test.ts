// One call from our side into each mode's main function, and it moves.
import { expect, test } from "bun:test";
import type { BikeState, BikeStep } from "../engine/src/upstream/bike.d.ts";
import type { DroneBody } from "../engine/src/upstream/drone.d.ts";
import type { Quad } from "../engine/src/upstream/sculling.d.ts";
import type { CarBody } from "../engine/src/upstream/take-wheel.d.ts";
import { createQuad, rowQuad } from "../river/sculling.mjs";
import { createBikeState, stepBike } from "../viewer/bike.mjs";
import { flyDrone, launch, sticks } from "../viewer/drone.mjs";
import { drive, takeWheel } from "../viewer/take-wheel.mjs";

test("bike: pedalling for a second rolls it forward", () => {
  let state: BikeState = createBikeState();
  let at = { x: 0, y: 0 };
  for (let i = 0; i < 60; i++) {
    const step: BikeStep = stepBike(state, { held: new Set(["pedal"]), dt: 1 / 60, ...at, yaw: 0 });
    state = step.state;
    at = { x: step.x, y: step.y };
  }
  expect(state.speed).toBeGreaterThan(1);
  expect(Math.hypot(at.x, at.y)).toBeGreaterThan(1);
});

test("car: holding the gas for a second moves it along its heading", () => {
  const car: CarBody = takeWheel({ x: 0, y: 0, heading: 0 }, 0, 15, "plaid", null);
  for (let i = 0; i < 60; i++) drive(car, { gas: true }, 1 / 60, null);
  expect(car.speed).toBeGreaterThan(5);
  expect(car.y).toBeGreaterThan(1);
});

test("sculling: rowing for ten seconds drives the boat ahead", () => {
  let quad: Quad = createQuad({ at: [0, 0], heading: 0 });
  for (let i = 0; i < 600; i++) quad = rowQuad(quad, { row: true }, 1 / 60, 0.317);
  expect(quad.speed).toBeGreaterThan(3);
  expect(Math.hypot(quad.x, quad.y)).toBeGreaterThan(5);
});

test("drone: the climb stick lifts it off the ground", () => {
  let drone: DroneBody = launch(0, 0, 10, 0);
  const stick = { ...sticks(new Set()), climb: 1 };
  for (let i = 0; i < 120; i++) drone = flyDrone(drone, stick, 1 / 60, () => ({ land: 10 }));
  expect(drone.landed).toBe(false);
  expect(drone.z).toBeGreaterThan(20);
});
