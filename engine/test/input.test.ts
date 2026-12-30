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
  const key = (type: string, k: string) =>
    win.dispatchEvent(Object.assign(new Event(type), { key: k }));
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
