// Touch first, mouse and keys too. One finger dragging on the scene looks around; a short tap
// selects or walks to a spot; the thumb stick (or WASD and the arrows) walks, and Shift runs.
/** A press shorter than this, that moves less than `TAP_PX`, is a tap. */
export const TAP_MS = 300;
export const TAP_PX = 10;

/**
 * The movement intent keys alone ask for: a walk. Keys with Shift, or the stick at its rim, ask for
 * 1, a run. A mode turns intent into a speed.
 */
export const WALK_INTENT = 0.7;

/** A held control a mode asks for: a touch pad on screen and the keys that do the same. */
export interface Pad {
  id: string;
  label: string;
  /** Lower-case key names (`a`, `arrowleft`) that hold the pad the same as a thumb. */
  keys: string[];
}

export interface Input {
  look(): [number, number];
  /** True while the pad `id` is held by a thumb or one of its keys; a bare key name works too ("q", "shift", "space", "arrowup"). */
  held(name: string): boolean;
  /** Shows these pads in place of the stick, or the stick again with null. */
  setPads(pads: Pad[] | null): void;
  axes(): [number, number];
  taps(): { x: number; y: number }[];
  /** Taps on the round map since the last call; a drag that starts on it looks around like one on the scene and is not counted. */
  roundTaps(): number;
  /** Off while another control (map mode) owns the canvas: no look, no taps, nothing held. */
  enable(on: boolean): void;
  /** True while anything is held, so the loop keeps rendering. */
  active(): boolean;
  dispose(): void;
}

export function createInput(
  target: HTMLElement,
  stick: HTMLElement | null,
  onChange: () => void,
  padsRoot: HTMLElement | null = null,
  /** The round map over the scene: a drag that starts on it looks around, a tap on it is counted apart from the scene's taps. */
  round: HTMLElement | null = null,
): Input {
  let lookX = 0;
  let lookY = 0;
  const taps: { x: number; y: number }[] = [];
  const keys = new Set<string>();
  let stickAxes: [number, number] = [0, 0];
  const drags = new Map<
    number,
    { x: number; y: number; t: number; sx: number; sy: number; moved: boolean; round: boolean }
  >();
  let roundTapped = 0;
  let enabled = true;
  // Latched when a second finger lands; cleared only once every finger is up, so lifting one finger of
  // a pinch never turns into a look.
  let multi = false;
  const turn = () => Number(target.dataset.lookSpeed ?? 0.005);

  const down = (e: PointerEvent) => {
    const onRound = round !== null && e.target === round;
    if (!enabled || (e.target !== target && !onRound)) return;
    (onRound ? round : target).setPointerCapture(e.pointerId);
    // A second finger ends the look and the tap: it never spins the view.
    if (drags.size && !drags.has(e.pointerId)) {
      multi = true;
      for (const o of drags.values()) o.moved = true;
    }
    drags.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      sx: e.clientX,
      sy: e.clientY,
      t: performance.now(),
      moved: drags.size > 0,
      round: onRound,
    });
  };
  const move = (e: PointerEvent) => {
    const d = drags.get(e.pointerId);
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > TAP_PX) d.moved = true;
    if (d.moved && !multi && drags.size === 1) {
      lookX += dx * turn();
      lookY += dy * turn();
      onChange();
    }
  };
  const up = (e: PointerEvent) => {
    const d = drags.get(e.pointerId);
    drags.delete(e.pointerId);
    if (!drags.size) multi = false;
    if (d && !d.moved && performance.now() - d.t < TAP_MS) {
      if (d.round) {
        // A tap on the round map is not a tap on the scene: it must not walk there.
        roundTapped++;
        onChange();
        return;
      }
      const r = target.getBoundingClientRect();
      taps.push({ x: e.clientX - r.left, y: e.clientY - r.top });
      onChange();
    }
  };
  target.addEventListener("pointerdown", down);
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
  target.addEventListener("pointercancel", up);
  // Pointer capture sends the rest of a touch that began on the round map to it.
  const roundKey = (e: KeyboardEvent) => {
    if (!enabled || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    roundTapped++;
    onChange();
  };
  if (round) {
    round.addEventListener("pointerdown", down);
    round.addEventListener("pointermove", move);
    round.addEventListener("pointerup", up);
    round.addEventListener("pointercancel", up);
    round.addEventListener("keydown", roundKey);
  }

  const keyOn = (e: KeyboardEvent) => {
    if (!enabled) return;
    if (e.target instanceof HTMLInputElement) return;
    keys.add(e.key.toLowerCase());
    onChange();
  };
  const keyOff = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
  addEventListener("keydown", keyOn);
  addEventListener("keyup", keyOff);
  addEventListener("blur", () => keys.clear());

  let stickId: number | null = null;
  const resetStick = () => {
    stickId = null;
    stickAxes = [0, 0];
    if (!stick) return;
    stick.classList.remove("held");
    stick.style.setProperty("--x", "0%");
    stick.style.setProperty("--y", "0%");
  };
  const setStick = (e: PointerEvent) => {
    if (!stick) return;
    const r = stick.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const rad = r.width / 2;
    let dx = (e.clientX - cx) / rad;
    let dy = (e.clientY - cy) / rad;
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    stickAxes = [-dy, dx];
    stick.style.setProperty("--x", `${dx * 50}%`);
    stick.style.setProperty("--y", `${dy * 50}%`);
    onChange();
  };
  if (stick) {
    stick.addEventListener("pointerdown", (e) => {
      if (!enabled) return;
      stickId = e.pointerId;
      stick.setPointerCapture(e.pointerId);
      stick.classList.add("held");
      setStick(e);
      e.preventDefault();
    });
    stick.addEventListener("pointermove", (e) => {
      if (e.pointerId === stickId) setStick(e);
    });
    stick.addEventListener("pointerup", (e) => {
      if (e.pointerId === stickId) resetStick();
    });
    stick.addEventListener("pointercancel", (e) => {
      if (e.pointerId === stickId) resetStick();
    });
  }

  // Touch pads: one button each, held while a finger is on it.
  let pads: Pad[] = [];
  const touched = new Map<string, Set<number>>();
  let padButtons: HTMLElement[] = [];
  const setPads = (list: Pad[] | null) => {
    pads = list ?? [];
    touched.clear();
    if (stick) stick.hidden = pads.length > 0;
    if (!padsRoot) return;
    padsRoot.hidden = pads.length === 0;
    padButtons = [];
    padsRoot.replaceChildren(
      ...pads.map((p) => {
        const b = padsRoot.ownerDocument.createElement("button");
        b.type = "button";
        b.className = "pad";
        b.dataset.pad = p.id;
        b.textContent = p.label;
        const release = (e: PointerEvent) => {
          touched.get(p.id)?.delete(e.pointerId);
          b.classList.toggle("held", !!touched.get(p.id)?.size);
          onChange();
        };
        b.addEventListener("pointerdown", (e) => {
          if (!enabled) return;
          b.setPointerCapture(e.pointerId);
          touched.set(p.id, (touched.get(p.id) ?? new Set()).add(e.pointerId));
          b.classList.add("held");
          e.preventDefault();
          onChange();
        });
        b.addEventListener("pointerup", release);
        b.addEventListener("pointercancel", release);
        padButtons.push(b);
        return b;
      }),
    );
  };
  const held = (name: string) => {
    const pad = pads.find((p) => p.id === name);
    if (!pad) return keys.has(name === "space" ? " " : name.toLowerCase());
    return !!touched.get(pad.id)?.size || pad.keys.some((k) => keys.has(k));
  };

  const on = (...k: string[]) => (k.some((x) => keys.has(x)) ? 1 : 0);
  return {
    held,
    setPads,
    look() {
      const out: [number, number] = [lookX, lookY];
      lookX = lookY = 0;
      return out;
    },
    axes() {
      let kf = on("w", "arrowup") - on("s", "arrowdown");
      let kr = on("d", "arrowright") - on("a", "arrowleft");
      const kl = Math.hypot(kf, kr);
      if (kl) {
        // Diagonals are no faster than straight lines; Shift turns a walk into a run.
        const want = keys.has("shift") ? 1 : WALK_INTENT;
        kf = (kf / kl) * want;
        kr = (kr / kl) * want;
      }
      let f = kf + stickAxes[0];
      let r = kr + stickAxes[1];
      const len = Math.hypot(f, r);
      if (len > 1) {
        f /= len;
        r /= len;
      }
      return [f, r];
    },
    taps() {
      return taps.splice(0);
    },
    roundTaps() {
      const n = roundTapped;
      roundTapped = 0;
      return n;
    },
    enable(on) {
      enabled = on;
      if (!on) {
        drags.clear();
        multi = false;
        keys.clear();
        resetStick();
        touched.clear();
        for (const b of padButtons) b.classList.remove("held");
        taps.length = 0;
        roundTapped = 0;
        lookX = lookY = 0;
      }
    },
    active() {
      const [f, r] = this.axes();
      return f !== 0 || r !== 0 || drags.size > 0 || pads.some((p) => held(p.id));
    },
    dispose() {
      target.removeEventListener("pointerdown", down);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      if (round) {
        round.removeEventListener("pointerdown", down);
        round.removeEventListener("pointermove", move);
        round.removeEventListener("pointerup", up);
        round.removeEventListener("pointercancel", up);
        round.removeEventListener("keydown", roundKey);
      }
      removeEventListener("keydown", keyOn);
      removeEventListener("keyup", keyOff);
    },
  };
}
