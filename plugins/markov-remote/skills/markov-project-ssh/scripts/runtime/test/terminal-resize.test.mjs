import assert from "node:assert/strict";
import { test } from "node:test";
import * as terminal from "../terminal-client.mjs";

test("terminal height can be dragged in both directions and retained", () => {
  assert.equal(typeof terminal.bindTerminalResize, "function");
  const events = new Map();
  const attributes = new Map();
  const values = new Map();
  const handle = {
    addEventListener(name, callback) { events.set(name, callback); },
    setAttribute(name, value) { attributes.set(name, value); },
    setPointerCapture(id) { this.captured = id; },
  };
  const screen = {
    style: {},
    getBoundingClientRect() { return { height: parseInt(this.style.height, 10) || 500 }; },
  };
  const memory = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
  const trigger = (name, fields) => events.get(name)({
    pointerId: 7, button: 0, preventDefault() {}, ...fields,
  });
  terminal.bindTerminalResize(screen, handle, memory);
  trigger("pointerdown", { clientY: 600 });
  assert.equal(handle.captured, 7);
  trigger("pointermove", { clientY: 740 });
  assert.equal(screen.style.height, "640px");
  trigger("pointermove", { clientY: 540 });
  assert.equal(screen.style.height, "440px");
  trigger("pointerup", {});
  assert.deepEqual([...values.values()], ["440"]);
  assert.equal(attributes.get("aria-valuenow"), "440");

  trigger("keydown", { key: "ArrowDown" });
  assert.equal(screen.style.height, "472px");
  trigger("keydown", { key: "Home" });
  assert.equal(screen.style.height, "240px");
  const reopened = { ...screen, style: {} };
  terminal.bindTerminalResize(reopened, handle, memory);
  assert.equal(reopened.style.height, "240px");
});
