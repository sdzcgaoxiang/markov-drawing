import assert from "node:assert/strict";
import { test } from "node:test";
import * as client from "../terminal-client.mjs";

test("shell text receives prompt and command colors while ANSI colors and output are preserved", () => {
  assert.equal(typeof client.colorShellLines, "function");
  const prompt = "[root@server ~]# ";
  const makeLine = (text, { wrapped = false, colored = [] } = {}) => ({
    length: text.length,
    isWrapped: wrapped,
    translateToString: () => text,
    getCell(x) {
      return {
        getChars: () => text[x],
        getWidth: () => 1,
        isFgDefault: () => !colored.includes(x),
      };
    },
  });
  const lines = [
    makeLine(prompt + "echo hi", { colored: [prompt.length + 5, prompt.length + 6] }),
    makeLine(" && pwd", { wrapped: true }),
    makeLine("ordinary output"),
  ];
  let listener;
  const visible = [];
  const terminal = {
    rows: 4, cols: 80,
    buffer: { active: {
      type: "normal", viewportY: 0, baseY: 0, cursorY: 3, length: lines.length,
      getLine: (i) => lines[i],
    } },
    onWriteParsed: (cb) => { listener = cb; },
    onResize() {},
    onScroll() {},
    registerMarker(offset) {
      return {
        line: 3 + offset,
        isDisposed: false,
        dispose() { this.isDisposed = true; },
      };
    },
    registerDecoration({ marker, ...span }) { visible.push({ marker, ...span }); },
  };
  client.colorShellLines(terminal);
  listener();
  assert.equal(visible.length, 3);
  assert.deepEqual(visible.map(({marker, x, width}) => [marker.line, x, width]), [
    [0, 0, prompt.length], [0, prompt.length, 5], [1, 0, 7],
  ]);
  assert.notEqual(visible[0].foregroundColor, visible[1].foregroundColor);
  assert.equal(visible[1].foregroundColor, visible[2].foregroundColor);
  listener();
  assert.equal(visible.length, 3);
  lines[0] = makeLine("replacement output");
  listener();
  assert.ok(visible.every(({ marker }) => marker.isDisposed));
  terminal.buffer.active.type = "alternate";
  lines[0] = makeLine(prompt + "echo hi");
  listener();
  assert.equal(visible.length, 3);
});
