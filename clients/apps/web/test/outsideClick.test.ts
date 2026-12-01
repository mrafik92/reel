import { describe, expect, test } from "bun:test";
import { outsideClick } from "../src/lib/outsideClick";

const wrap = { name: "wrap" };
const card = { name: "card" };
const on = (target: unknown, button = 0) => ({ target, currentTarget: wrap, button });

describe("outsideClick", () => {
  test("press and release on the empty space closes", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(wrap));
    h.onClick(on(wrap));
    expect(closed).toBe(1);
  });

  test("a click on the card does nothing", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(card));
    h.onClick(on(card));
    expect(closed).toBe(0);
  });

  test("a selection dragged out of the card doesn't close", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(card));
    h.onClick(on(wrap));
    expect(closed).toBe(0);
  });

  test("a press on the empty space released over the card doesn't close", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(wrap));
    h.onClick(on(card));
    expect(closed).toBe(0);
  });

  test("only the main button counts", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(wrap, 2));
    h.onClick(on(wrap, 2));
    h.onMouseDown(on(wrap, 2));
    h.onClick(on(wrap));
    expect(closed).toBe(0);
  });

  test("one press closes once", () => {
    let closed = 0;
    const h = outsideClick(() => closed++);
    h.onMouseDown(on(wrap));
    h.onClick(on(wrap));
    h.onClick(on(wrap));
    expect(closed).toBe(1);
  });

  test("does nothing while disabled", () => {
    let closed = 0;
    let enabled = false;
    const h = outsideClick(() => closed++, () => enabled);
    h.onMouseDown(on(wrap));
    h.onClick(on(wrap));
    expect(closed).toBe(0);
    enabled = true;
    h.onMouseDown(on(wrap));
    h.onClick(on(wrap));
    expect(closed).toBe(1);
  });
});
