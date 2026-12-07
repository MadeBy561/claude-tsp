import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEAR_STATUS, Signals, folderReport, oneLine, statusReport, titleReport } from "../dist/signals.js";

const msg = report => Buffer.from(report.match(/:msg=([A-Za-z0-9+/=]+)/)?.[1] ?? "", "base64").toString("utf8");

test("a status report carries the state, what a blocked session waits on, the program and a reason", () => {
  assert.equal(statusReport({ state: "idle" }, "claude-tsp"), "\x1b]7501;state=idle:app=claude-tsp\x1b\\");
  assert.equal(statusReport({ state: "working" }, "claude-tsp"), "\x1b]7501;state=working:app=claude-tsp\x1b\\");
  const blocked = statusReport({ state: "blocked", kind: "permission", msg: "Run this command? rm -rf build" }, "claude-tsp");
  assert.match(blocked, /^\x1b\]7501;state=blocked:kind=permission:app=claude-tsp:msg=[A-Za-z0-9+/=]+\x1b\\$/);
  assert.equal(msg(blocked), "Run this command? rm -rf build");
  assert.equal(msg(statusReport({ state: "error", msg: "API Error: 529\nOverloaded" }, "claude-tsp")), "API Error: 529 Overloaded");
  // A reason is for a block or a failure only, and an empty one is left out.
  assert.equal(statusReport({ state: "blocked", kind: "question", msg: " \n " }, "claude-tsp"), "\x1b]7501;state=blocked:kind=question:app=claude-tsp\x1b\\");
});

test("what is told is one printable line within the protocol's limits", () => {
  assert.equal(oneLine("a\x1b[31m\tb\r\nc\x07  d", 80), "a [31m b c d");
  assert.equal([...oneLine("é".repeat(500), 240)].length, 240);
  const long = statusReport({ state: "error", msg: "x".repeat(5000) }, "claude-tsp");
  assert.ok(long.length < 3300 && Buffer.byteLength(msg(long)) <= 2048);
  // Nothing in a report can end the sequence early or start another.
  for (const report of [long, titleReport("a\x07b\x1b]0;c"), statusReport({ state: "idle" }, "bad app;name:x=y")]) assert.equal(report.slice(2, -1).replace(/\x1b\\?$/, "").search(/[\x00-\x1f\x7f]/), -1, JSON.stringify(report));
  assert.equal(statusReport({ state: "idle" }, "bad app;name:x=y"), "\x1b]7501;state=idle:app=badappnamexy\x1b\\");
  assert.equal(folderReport("/home/me/my project/é", "box"), "\x1b]7;file://box/home/me/my%20project/%C3%A9\x07");
});

test("each signal is written when it changes, and the record is taken back at the end", () => {
  const out = [];
  const signals = new Signals(text => out.push(text), "claude-tsp", "/proj");
  signals.status({ state: "idle" });
  signals.status({ state: "idle" });
  signals.title("");
  signals.folder("/proj");
  assert.equal(out.length, 1, "an unchanged status, no name and the starting folder write nothing");
  signals.status({ state: "working" });
  signals.title("Fix the login bug");
  signals.title("Fix the login bug");
  signals.folder("/proj/.claude/worktrees/x");
  assert.deepEqual(out.slice(1), ["\x1b]7501;state=working:app=claude-tsp\x1b\\", "\x1b]0;Fix the login bug\x07", folderReport("/proj/.claude/worktrees/x")]);

  // Another program takes the terminal: ours is taken back, and told again afterwards.
  out.length = 0;
  signals.release();
  assert.deepEqual(out, [CLEAR_STATUS, "\x1b]0;\x07"]);
  signals.status({ state: "working" });
  signals.title("Fix the login bug");
  assert.equal(out.length, 4);

  out.length = 0;
  signals.status({ state: "done" });
  signals.close();
  assert.deepEqual(out.slice(1), [CLEAR_STATUS, "\x1b]0;\x07"]);
  signals.status({ state: "working" });
  signals.close();
  assert.equal(out.length, 3, "nothing is written after the end");
});

test("the resume report names the command and its folder, signed with the terminal's token", async () => {
  const { createHash } = await import("node:crypto");
  const { resumeClear, resumeReport, takeResumeToken, Signals: Fresh } = await import("../dist/signals.js");
  const token = "dummy-token-replace-me";
  // The specification's own example of what is hashed for a clear.
  const clear = resumeClear(token, 74877, 1795543200);
  assert.equal(clear, `\x1b]7577;pid=74877:time=1795543200:clear=1:mac=${createHash("sha256").update("pid=74877:time=1795543200:clear=1:dummy-token-replace-me").digest("hex")}\x1b\\`);
  const report = resumeReport(["/opt/bin/claude-tsp", "--add-dir", "/tmp/a b", "", "--resume", "3d0c4a8d"], "/home/me/work", token, 4242, 1795543201);
  const body = report.slice("\x1b]7577;".length, report.indexOf(":mac="));
  assert.equal(body, `pid=4242:time=1795543201:argv=${["/opt/bin/claude-tsp", "--add-dir", "/tmp/a b", "", "--resume", "3d0c4a8d"].map(arg => Buffer.from(arg).toString("base64")).join(",")}:cwd=${Buffer.from("/home/me/work").toString("base64")}`);
  assert.match(report, /:mac=[0-9a-f]{64}\x1b\\$/);
  assert.equal(report.slice(report.indexOf(":mac=") + 5, -2), createHash("sha256").update(`${body}:${token}`).digest("hex"));
  // What a terminal would reject is not sent at all.
  assert.equal(resumeReport(["./claude-tsp"], "/home/me", token, 1, 1), null);
  assert.equal(resumeReport(["-claude"], "/home/me", token, 1, 1), null);
  assert.equal(resumeReport(["claude-tsp", "a\nb"], "/home/me", token, 1, 1), null);
  assert.equal(resumeReport(["claude-tsp"], "work", token, 1, 1), null);
  assert.equal(resumeReport(["claude-tsp"], "/home/me", "", 1, 1), null);
  assert.equal(resumeReport(["claude-tsp", ...Array.from({ length: 64 }, () => "x")], "/home/me", token, 1, 1), null);
  assert.equal(resumeReport(["claude-tsp", "x".repeat(3000)], "/home/me", token, 1, 1), null);
  assert.ok(resumeReport(["claude-tsp"], "/home/me", token, 1, 1));

  // The token leaves the environment when it is read, so nothing started later inherits it.
  const env = { OSC7577_TOKEN: "abcdefghijklmnopqrstuv_-", OTHER: "1" };
  assert.equal(takeResumeToken(env), "abcdefghijklmnopqrstuv_-");
  assert.deepEqual(env, { OTHER: "1" });
  assert.equal(takeResumeToken({ OSC7577_TOKEN: "too short" }), "");
  assert.equal(takeResumeToken({}), "");

  const written = [];
  const signals = new Fresh(text => written.push(text), "claude-tsp", "/home/me", token);
  signals.resume(["/opt/bin/claude-tsp"], "/home/me");
  signals.resume(["/opt/bin/claude-tsp"], "/home/me");
  signals.resume(["/opt/bin/claude-tsp", "--resume", "s1"], "/home/me");
  assert.equal(written.length, 2, "a command is reported once, and again when it changes");
  const times = written.map(text => Number(/time=(\d+)/.exec(text)[1]));
  assert.ok(times[1] > times[0], "each report is later than the one before");
  signals.forget();
  assert.match(written[2], /:clear=1:mac=/);
  signals.forget();
  assert.equal(written.length, 3);
  // Without a token the terminal does not take reports: none is written.
  const quiet = [];
  const plain = new Fresh(text => quiet.push(text), "claude-tsp", "/home/me");
  plain.resume(["/opt/bin/claude-tsp"], "/home/me");
  plain.forget();
  assert.deepEqual(quiet, []);
});
