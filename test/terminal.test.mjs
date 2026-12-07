// The terminal's output (src/terminal.ts): writes that do not wait on a terminal that has stopped reading.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Terminal } from "../dist/terminal.js";

function stream(isTTY = true) {
  const out = new EventEmitter();
  out.isTTY = isTTY;
  out.modes = [];
  out._handle = { setBlocking: blocking => out.modes.push(blocking) };
  out.writableNeedDrain = false;
  out.writableLength = 0;
  return out;
}

test("a terminal is switched to writes that queue, and back for whoever takes the pane next", () => {
  const out = stream();
  const terminal = new Terminal(out);
  terminal.free();
  terminal.hold();
  assert.deepEqual(out.modes, [false, true]);
  // A pipe is left as it is: only a terminal makes Node wait.
  const pipe = stream(false);
  new Terminal(pipe).free();
  assert.deepEqual(pipe.modes, []);
});

test("behind and waiting are the stream's own account, and caughtUp fires once on drain", () => {
  const out = stream();
  const terminal = new Terminal(out);
  assert.equal(terminal.behind, false);
  out.writableNeedDrain = true;
  out.writableLength = 40_000;
  assert.equal(terminal.behind, true);
  assert.equal(terminal.waiting, 40_000);
  let calls = 0;
  terminal.caughtUp(() => calls++);
  out.emit("drain");
  out.emit("drain");
  assert.equal(calls, 1);
});

test("flushed waits for the terminal, but not past its limit", async () => {
  const out = stream();
  const terminal = new Terminal(out);
  let at = Date.now();
  await terminal.flushed(500);
  assert.ok(Date.now() - at < 50, "nothing waiting: at once");
  out.writableLength = 10;
  setTimeout(() => (out.writableLength = 0), 40);
  at = Date.now();
  await terminal.flushed(2000);
  assert.ok(Date.now() - at < 500, "taken after 40 ms");
  out.writableLength = 10;
  at = Date.now();
  await terminal.flushed(120);
  assert.ok(Date.now() - at >= 110, "a terminal that never reads: the limit");
});
