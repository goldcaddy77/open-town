import { beforeEach, expect, test } from "bun:test";
import { createInput } from "../src/input";

// A canvas stand-in: an event target with the few members the input reads.
function fakeCanvas() {
  const t = new EventTarget() as unknown as HTMLElement & {
    fire(type: string, id: number, x: number, y: number): void;
  };
  Object.assign(t, {
    dataset: {},
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  t.fire = (type, id, x, y) => {
    const e = Object.assign(new Event(type), { pointerId: id, clientX: x, clientY: y });
    Object.defineProperty(e, "target", { value: t });
    t.dispatchEvent(e);
  };
  return t;
}

beforeEach(() => {
  Object.assign(globalThis, { addEventListener() {}, removeEventListener() {} });
});

test("one finger dragging looks around", () => {
  const c = fakeCanvas();
  const input = createInput(c, null, () => {});
  c.fire("pointerdown", 1, 100, 300);
  c.fire("pointermove", 1, 140, 300);
  expect(input.look()[0]).toBeGreaterThan(0);
});

test("a second finger never spins the view, even when one lifts first", () => {
  const c = fakeCanvas();
  const input = createInput(c, null, () => {});
  c.fire("pointerdown", 1, 120, 300);
  c.fire("pointerdown", 2, 270, 300);
  c.fire("pointermove", 1, 100, 300);
  c.fire("pointermove", 2, 290, 300);
  c.fire("pointerup", 2, 290, 300);
  c.fire("pointermove", 1, 145, 300);
  expect(input.look()).toEqual([0, 0]);
  c.fire("pointerup", 1, 145, 300);
  expect(input.taps()).toEqual([]);
  // A fresh single finger looks again.
  c.fire("pointerdown", 1, 100, 300);
  c.fire("pointermove", 1, 130, 300);
  expect(input.look()[0]).toBeGreaterThan(0);
});

test("turned off, keys and the stick hold nothing", () => {
  const c = fakeCanvas();
  const input = createInput(c, null, () => {});
  input.enable(false);
  c.fire("pointerdown", 1, 100, 300);
  c.fire("pointermove", 1, 160, 300);
  expect(input.look()).toEqual([0, 0]);
  expect(input.active()).toBe(false);
});

test("turned off, held keys and the thumb stick are cleared and stay ignored", () => {
  const win = new EventTarget();
  Object.assign(globalThis, {
    HTMLInputElement: class {},
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
  });
  const key = (type: string, k: string) => win.dispatchEvent(Object.assign(new Event(type), { key: k }));
  const classes = new Set<string>();
  const stick = new EventTarget() as unknown as HTMLElement;
  Object.assign(stick, {
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    style: { setProperty() {} },
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  });
  const press = (type: string, x: number, y: number) =>
    stick.dispatchEvent(
      Object.assign(new Event(type), { pointerId: 7, clientX: x, clientY: y, preventDefault() {} }),
    );
  const input = createInput(fakeCanvas(), stick, () => {});
  key("keydown", "w");
  expect(input.axes()[0]).toBeGreaterThan(0);
  press("pointerdown", 100, 50);
  expect(input.axes()[1]).toBeGreaterThan(0);
  expect(classes.has("held")).toBe(true);
  input.enable(false);
  expect(input.axes()).toEqual([0, 0]);
  expect(input.active()).toBe(false);
  expect(classes.has("held")).toBe(false);
  key("keydown", "w");
  press("pointerdown", 100, 50);
  expect(input.axes()).toEqual([0, 0]);
  input.enable(true);
  expect(input.axes()).toEqual([0, 0]);
  input.dispose();
});

test("pads: a thumb on a pad or one of its keys holds it, the stick is swapped out, and two thumbs hold two pads", () => {
  const win = new EventTarget();
  Object.assign(globalThis, {
    HTMLInputElement: class {},
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
  });
  const key = (type: string, k: string) => win.dispatchEvent(Object.assign(new Event(type), { key: k }));
  const made: HTMLElement[] = [];
  const root = {
    hidden: true,
    ownerDocument: {
      createElement() {
        const b = new EventTarget() as unknown as HTMLElement;
        Object.assign(b, {
          dataset: {},
          setPointerCapture() {},
          classes: new Set<string>(),
          classList: {
            add: (c: string) => (b as unknown as { classes: Set<string> }).classes.add(c),
            remove: (c: string) => (b as unknown as { classes: Set<string> }).classes.delete(c),
            toggle: (c: string, on: boolean) =>
              (b as unknown as { classes: Set<string> }).classes[on ? "add" : "delete"](c),
          },
        });
        made.push(b);
        return b;
      },
    },
    replaceChildren() {},
  } as unknown as HTMLElement;
  const stick = Object.assign(new EventTarget(), {
    hidden: false,
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {} },
  }) as unknown as HTMLElement;
  const input = createInput(fakeCanvas(), stick, () => {}, root);
  const pad = [
    { id: "left", label: "Left oar", keys: ["a", "arrowleft"] },
    { id: "right", label: "Right oar", keys: ["d"] },
  ];
  expect(input.held("left")).toBe(false);
  input.setPads(pad);
  expect(stick.hidden).toBe(true);
  expect(root.hidden).toBe(false);
  expect(made).toHaveLength(2);
  const touch = (b: HTMLElement | undefined, type: string, id: number) =>
    b!.dispatchEvent(Object.assign(new Event(type), { pointerId: id, preventDefault() {} }));
  touch(made[0], "pointerdown", 1);
  touch(made[1], "pointerdown", 2);
  expect([input.held("left"), input.held("right")]).toEqual([true, true]);
  touch(made[0], "pointerup", 1);
  expect([input.held("left"), input.held("right")]).toEqual([false, true]);
  key("keydown", "ArrowLeft");
  expect(input.held("left")).toBe(true);
  key("keyup", "ArrowLeft");
  expect(input.held("left")).toBe(false);
  // A bare key name, for keys no pad owns.
  key("keydown", "Escape");
  expect(input.held("escape")).toBe(true);
  key("keyup", "Escape");
  // Input switched off mid-hold (the map took the canvas): nothing is held and no pad stays drawn pressed.
  touch(made[0], "pointerdown", 3);
  const classesOf = (b: HTMLElement | undefined) => (b as unknown as { classes: Set<string> }).classes;
  expect(classesOf(made[0]).has("held")).toBe(true);
  input.enable(false);
  expect(classesOf(made[0]).has("held")).toBe(false);
  expect(input.held("left")).toBe(false);
  input.enable(true);
  input.setPads(null);
  expect(stick.hidden).toBe(false);
  expect(root.hidden).toBe(true);
  input.dispose();
});

// The round map over the scene: a drag that starts on it looks around, a tap on it is its own tap.
function fakeRound() {
  const r = fakeCanvas();
  return r;
}

test("a drag that starts on the round map looks around and is not a tap", () => {
  const c = fakeCanvas();
  const round = fakeRound();
  const input = createInput(c, null, () => {}, null, round);
  round.fire("pointerdown", 1, 300, 500);
  round.fire("pointermove", 1, 340, 500);
  round.fire("pointerup", 1, 340, 500);
  expect(input.look()[0]).toBeGreaterThan(0);
  expect(input.roundTaps()).toBe(0);
  expect(input.taps()).toEqual([]);
});

test("a tap on the round map counts once, and never walks the scene", () => {
  const c = fakeCanvas();
  const round = fakeRound();
  const input = createInput(c, null, () => {}, null, round);
  round.fire("pointerdown", 1, 300, 500);
  round.fire("pointerup", 1, 301, 500);
  expect(input.taps()).toEqual([]);
  expect(input.roundTaps()).toBe(1);
  expect(input.roundTaps()).toBe(0);
});

test("turned off (overhead), the round map holds nothing", () => {
  const c = fakeCanvas();
  const round = fakeRound();
  const input = createInput(c, null, () => {}, null, round);
  input.enable(false);
  round.fire("pointerdown", 1, 300, 500);
  round.fire("pointerup", 1, 300, 500);
  expect(input.roundTaps()).toBe(0);
});

test("a key is held from its press to its release, by the name the browser gives it", () => {
  const on: Record<string, (e: unknown) => void> = {};
  Object.assign(globalThis, {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      on[type] = fn;
    },
    removeEventListener() {},
  });
  const input = createInput(fakeCanvas(), null, () => {});
  expect(input.held("q")).toBe(false);
  on.keydown!({ key: "Q", target: null });
  expect(input.held("q")).toBe(true);
  on.keydown!({ key: " ", target: null });
  expect(input.held("space")).toBe(true);
  on.keyup!({ key: "q" });
  expect(input.held("q")).toBe(false);
  expect(input.held("space")).toBe(true);
  // A look, the stick and a tap are not keys.
  expect(input.held("shift")).toBe(false);
});
