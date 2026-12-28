// Touch first, mouse and keys too. One finger dragging on the scene looks around; a short tap
// selects or walks to a spot; the thumb stick (or WASD and the arrows) walks, and Shift runs.
const TAP_MS = 300;
const TAP_PX = 10;

/**
 * The movement intent keys alone ask for: a walk. Keys with Shift, or the stick at its rim, ask for
 * 1, a run. A mode turns intent into a speed.
 */
export const WALK_INTENT = 0.7;

export interface Input {
  look(): [number, number];
  axes(): [number, number];
  taps(): { x: number; y: number }[];
  /** True while anything is held, so the loop keeps rendering. */
  active(): boolean;
  dispose(): void;
}

export function createInput(target: HTMLElement, stick: HTMLElement | null, onChange: () => void): Input {
  let lookX = 0;
  let lookY = 0;
  const taps: { x: number; y: number }[] = [];
  const keys = new Set<string>();
  let stickAxes: [number, number] = [0, 0];
  const drags = new Map<
    number,
    { x: number; y: number; t: number; sx: number; sy: number; moved: boolean }
  >();
  const turn = () => Number(target.dataset.lookSpeed ?? 0.005);

  const down = (e: PointerEvent) => {
    if (e.target !== target) return;
    target.setPointerCapture(e.pointerId);
    drags.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      sx: e.clientX,
      sy: e.clientY,
      t: performance.now(),
      moved: false,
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
    if (d.moved) {
      lookX += dx * turn();
      lookY += dy * turn();
      onChange();
    }
  };
  const up = (e: PointerEvent) => {
    const d = drags.get(e.pointerId);
    drags.delete(e.pointerId);
    if (d && !d.moved && performance.now() - d.t < TAP_MS) {
      const r = target.getBoundingClientRect();
      taps.push({ x: e.clientX - r.left, y: e.clientY - r.top });
      onChange();
    }
  };
  target.addEventListener("pointerdown", down);
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
  target.addEventListener("pointercancel", up);

  const keyOn = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    keys.add(e.key.toLowerCase());
    onChange();
  };
  const keyOff = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
  addEventListener("keydown", keyOn);
  addEventListener("keyup", keyOff);
  addEventListener("blur", () => keys.clear());

  let stickId: number | null = null;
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
      stickId = e.pointerId;
      stick.setPointerCapture(e.pointerId);
      stick.classList.add("held");
      setStick(e);
      e.preventDefault();
    });
    stick.addEventListener("pointermove", (e) => {
      if (e.pointerId === stickId) setStick(e);
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId !== stickId) return;
      stickId = null;
      stickAxes = [0, 0];
      stick.classList.remove("held");
      stick.style.setProperty("--x", "0%");
      stick.style.setProperty("--y", "0%");
    };
    stick.addEventListener("pointerup", release);
    stick.addEventListener("pointercancel", release);
  }

  const on = (...k: string[]) => (k.some((x) => keys.has(x)) ? 1 : 0);
  return {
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
    active() {
      const [f, r] = this.axes();
      return f !== 0 || r !== 0 || drags.size > 0;
    },
    dispose() {
      target.removeEventListener("pointerdown", down);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      removeEventListener("keydown", keyOn);
      removeEventListener("keyup", keyOff);
    },
  };
}
