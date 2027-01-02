// Drone mode: take off from where you stand, fly over the roofs and land walking. Left thumb on the stick (or W A S D)
// flies, the right thumb drags (or Q and E) to turn, Up and Down (or R and F) climb and descend, Land sets it down.
// It keeps a set height above the roofs and a set distance from house walls (town settings `drone.roof_clearance_m`
// and `drone.wall_clearance_m`), so it never looks closely into a window or a yard; it flies into no tree and no
// ground, and a crash puts it back where it took off. Uses only the feature context, so it works in any town.
import { type Control, defineFeature } from "@opentown/engine";
import { z } from "zod";
import {
  type Command,
  type Event,
  inAir,
  type Limits,
  land,
  lookPitch,
  NO_COMMAND,
  onGround,
  type Speeds,
  type State,
  step,
  takeOff,
  type World,
} from "./flight";

const settings = z.object({
  roof_clearance_m: z.number().nonnegative().default(8),
  wall_clearance_m: z.number().nonnegative().default(12),
  /** The highest it may fly above the ground under it. */
  ceiling_m: z.number().positive().default(120),
  /** The lowest it may fly above the ground under it. */
  ground_gap_m: z.number().positive().default(1.5),
  /** The height above the ground a take-off climbs to, at least. */
  takeoff_m: z.number().positive().default(20),
  cruise_mps: z.number().positive().default(14),
  climb_mps: z.number().positive().default(5),
  land_mps: z.number().positive().default(3),
  turn_rps: z.number().positive().default(1.6),
});

/** A spot this far above the ground in a link with no flight in it is a person standing, not a drone in the air. */
const STANDING_M = 2.5;
/** How the camera looks on take-off: a little down, so the roofs are what is seen. */
const TAKEOFF_PITCH = -0.3;
/** Eye height when the town sets none: walking uses the same setting, so the view does not shift between the two. */
const EYE_FALLBACK_M = 1.6;
const NOTICE_S = 2.5;
const EASE_PER_S = 2.5;

export default defineFeature({
  id: "drone",
  kind: "mode",
  title: "Drone",
  settings,
  setup(ctx, s) {
    const cam = ctx.camera;
    // A town may tune the limits in its settings; the feature's own defaults apply otherwise.
    const setting = (key: string, fallback: number) => {
      const v = ctx.town.settings[`drone.${key}`];
      return typeof v === "number" && v >= 0 ? v : fallback;
    };
    const limits = (): Limits => ({
      roofClearanceM: setting("roof_clearance_m", s.roof_clearance_m),
      wallClearanceM: setting("wall_clearance_m", s.wall_clearance_m),
      ceilingM: setting("ceiling_m", s.ceiling_m) || s.ceiling_m,
      groundGapM: s.ground_gap_m,
      takeoffM: s.takeoff_m,
    });
    const speeds: Speeds = {
      cruiseMps: s.cruise_mps,
      climbMps: s.climb_mps,
      landMps: s.land_mps,
      turnRps: s.turn_rps,
      easePerS: EASE_PER_S,
    };
    const world: World = {
      ground: (e, n) => ctx.query.groundHeight(e, n),
      roofTop: (e, n, r) => ctx.query.obstacleTop(e, n, r, "building"),
      crownTop: (e, n) => ctx.query.obstacleTop(e, n, 0, "tree"),
      inArea: (e, n) => ctx.query.inArea(e, n),
      known: (e, n) => ctx.query.obstaclesKnown(e, n),
    };
    let st: State = onGround(world, 0, 0, 0);
    // Where the drone took off from, kept when the visitor stands it down for the map and it is entered again.
    let standingDownHome: State["home"] | null = null;
    let up = false;
    let down = false;
    let noticeLeft = 0;
    let shownControls = "";

    const eyeM = () => {
      const v = ctx.town.settings["walk.eye_height_m"];
      return typeof v === "number" && v > 0 ? v : EYE_FALLBACK_M;
    };
    const place = () => {
      // Off the air it is never below eye height over the ground, as walking stands: waiting, the first metre of a take-off and the
      // last of a landing keep the camera where it is, so it does not jump when the phase changes.
      cam.position.set(
        st.e,
        st.phase === "flying" ? st.y : Math.max(st.y, world.ground(st.e, st.n) + eyeM()),
        -st.n,
      );
      // Three.js yaw is counter-clockwise from -z (north); ours is clockwise from north.
      cam.rotation.set(st.pitch, -st.yaw, 0);
      ctx.invalidate();
    };
    const notice = (text: string) => {
      ctx.ui.setHint(text);
      noticeLeft = NOTICE_S;
    };
    /** The buttons for the state it is in: set again only when they change. */
    const showControls = () => {
      const list: Control[] =
        st.phase === "ready"
          ? [
              { id: "takeoff", label: "Take off", onPress: startTakeoff },
              // A way back to walking, for a spot where a tree keeps it from taking off.
              { id: "walk", label: "Walk", onPress: () => walkHere() },
            ]
          : st.phase === "flying"
            ? [
                {
                  id: "up",
                  label: "Up",
                  onPress: () => (up = true),
                  onRelease: () => (up = false),
                },
                {
                  id: "down",
                  label: "Down",
                  onPress: () => (down = true),
                  onRelease: () => (down = false),
                },
                { id: "land", label: "Land", onPress: startLanding },
              ]
            : [];
      const key = list.map((c) => c.id).join(",");
      if (key === shownControls) return;
      shownControls = key;
      up = down = false;
      ctx.ui.setControls(list.length ? list : null);
    };
    /** Back to walking where the drone is, level, facing the way it faced. */
    const walkHere = () =>
      ctx.modes.leave({
        position: { e: st.e, n: st.n, u: cam.position.y },
        yaw_deg: ((((st.yaw * 180) / Math.PI) % 360) + 360) % 360,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: cam.fov,
      });
    const startTakeoff = () => {
      const r = takeOff(world, st);
      st = r.state;
      if (r.refused) notice("A tree is over you. Tap Walk to move out from under it.");
      else st = { ...st, pitch: Math.min(st.pitch, TAKEOFF_PITCH) };
      showControls();
    };
    const startLanding = () => {
      const r = land(world, limits(), st);
      st = r.state;
      if (r.refused === "house") notice("Too close to a house to land. Fly out over open ground.");
      if (r.refused === "tree") notice("A tree is below you. Fly out over open ground to land.");
      if (r.refused === "unknown") notice("This part of town is still loading. Wait a moment, then land.");
      showControls();
    };
    const finish = (event: Event) => {
      if (event === "crashed") {
        notice("You crashed. You are back where you took off.");
        place();
      } else if (event === "landed") {
        // Walking, level, where it came down.
        st = { ...st, pitch: 0 };
        place();
        walkHere();
      } else if (event === "held-off" && noticeLeft <= 0)
        notice("Too close to a house. Climb to fly over it.");
      else if (event === "at-edge" && noticeLeft <= 0) notice("This is the edge of the area. Turn back.");
    };

    return {
      enter(start, from = "start") {
        const lim = limits();
        const yaw = (start.yaw_deg * Math.PI) / 180;
        let { e, n } = start.position;
        cam.fov = start.vfov_deg;
        cam.updateProjectionMatrix();
        // Never take off from inside a house: its drive or the road is where it waits.
        const ground = ctx.query.groundHeight(e, n);
        const wasInAir = from === "link" || (from === "start" && start.position.u > ground + STANDING_M);
        // A spot past the area's edge is moved to the nearest road inside it.
        if (!ctx.query.inArea(e, n)) {
          const r = ctx.query.nearestRoadPoint(e, n);
          if (r) [e, n] = [r.e, r.n];
          // No road inside to move to: the local origin, where the town's ground is drawn from.
          else if (ctx.query.inArea(0, 0)) [e, n] = [0, 0];
        }
        const home = (): [number, number] => {
          if (!ctx.query.inside(e, n)) return [e, n];
          const r = ctx.query.nearestRoadPoint(e, n);
          return r ? [r.e, r.n] : [e, n];
        };
        if (wasInAir) {
          st = inAir(world, lim, e, n, start.position.u, yaw);
          const [he, hn] = home();
          const kept = from === "start" ? standingDownHome : null;
          st = { ...st, pitch: (start.pitch_deg * Math.PI) / 180, home: kept ?? { e: he, n: hn, yaw } };
          ctx.ui.setHint(null);
        } else {
          [e, n] = home();
          st = { ...onGround(world, e, n, yaw), pitch: (start.pitch_deg * Math.PI) / 180 };
          shownControls = "";
          if (from === "mode") startTakeoff();
          else ctx.ui.setHint("Tap Take off.");
        }
        standingDownHome = null;
        if (from === "mode" && st.phase === "takeoff") ctx.ui.setHint(null);
        shownControls = "";
        showControls();
        if (wasInAir)
          ctx.ui.setHint("Stick or W A S D to fly. Drag or Q E to turn. Up and Down, or R and F, to climb.");
        place();
      },
      update(dt) {
        ctx.input.taps();
        const [lx, ly] = ctx.input.look();
        const held = ctx.input.held;
        let moved = false;
        if (lx || ly) {
          // Drag grabs the view, as in street-level photo viewers: drag left to look right.
          st = { ...st, yaw: st.yaw - lx, pitch: lookPitch(st.pitch, -ly) };
          moved = true;
          if (noticeLeft <= 0) ctx.ui.setHint(null);
        }
        const [f, r] = ctx.input.axes();
        const cmd: Command =
          st.phase === "flying"
            ? {
                forward: f,
                right: r,
                climb: (up || held("r") || held("space") ? 1 : 0) - (down || held("f") || held("c") ? 1 : 0),
                turn: (held("e") ? 1 : 0) - (held("q") ? 1 : 0),
              }
            : NO_COMMAND;
        if (cmd.forward || cmd.right || cmd.climb || cmd.turn) {
          if (noticeLeft <= 0) ctx.ui.setHint(null);
        }
        // Waiting, it stands on the ground as it is now: streamed land may arrive after it was set down.
        if (st.phase === "ready") {
          const g = world.ground(st.e, st.n);
          if (g !== st.y) {
            st = { ...st, y: g };
            moved = true;
          }
        }
        const before = st;
        const out = step(world, limits(), speeds, st, cmd, dt);
        st = out.state;
        showControls();
        if (noticeLeft > 0) {
          noticeLeft -= dt;
          if (noticeLeft <= 0) ctx.ui.setHint(null);
        }
        if (out.event) finish(out.event);
        const speed = Math.hypot(st.ve, st.vn, st.vy);
        moved ||=
          st !== before &&
          (st.e !== before.e || st.n !== before.n || st.y !== before.y || st.yaw !== before.yaw);
        if (moved || speed > 0.01) place();
        return moved || speed > 0.01 || st.phase === "takeoff" || st.phase === "landing";
      },
      exit() {
        standingDownHome = st.phase === "flying" || st.phase === "landing" ? st.home : null;
        up = down = false;
        shownControls = "";
        noticeLeft = 0;
        ctx.ui.setControls(null);
        ctx.ui.setHint(null);
      },
    };
  },
});
