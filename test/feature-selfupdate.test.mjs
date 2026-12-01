// `SelfUpdate` (src/features/selfupdate.ts): what it offers, and what it says at start.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SelfUpdate } from "../dist/features/selfupdate.js";
import { loadUpdateState, releasesOf, saveUpdateState } from "../dist/update.js";
import { VERSION } from "../dist/version.js";
import { fakeHost } from "./fixtures/host.mjs";

const root = mkdtempSync(join(tmpdir(), "ctsp-test-"));
// Nothing here may reach GitHub: a check would call this and fail.
const real = globalThis.fetch;
let calls = 0;
globalThis.fetch = () => {
  calls += 1;
  throw new Error("the network was touched");
};
process.env.CLAUDE_TSP_NO_UPDATE_CHECK = "1";

test.after(() => {
  globalThis.fetch = real;
  delete process.env.CLAUDE_TSP_NO_UPDATE_CHECK;
  rmSync(root, { recursive: true, force: true });
});

const fresh = () => {
  const dir = mkdtempSync(join(root, "case-"));
  process.env.CLAUDE_TSP_HOME = dir;
  return dir;
};
const releases = releasesOf([
  { tag_name: "v9.9.9", body: "newest" },
  { tag_name: "v9.9.8", body: "older" },
]);

test("offer is the newest release, and none when nothing newer is known", () => {
  const update = new SelfUpdate(fakeHost());
  assert.equal(update.offer(), null);
  update.newer = releases;
  assert.equal(update.offer().version, "9.9.9");
  update.newer = [];
  assert.equal(update.offer(), null);
});

test("a startup with the update check off asks nobody and says nothing on the first run", async () => {
  const dir = fresh();
  const host = fakeHost();
  const update = new SelfUpdate(host);
  await update.atStartup();
  assert.equal(calls, 0, "no request went out");
  assert.deepEqual(host.toasts, []);
  assert.equal(loadUpdateState(dir).ran, VERSION, "the version that ran is remembered");
});

test("a version that ran last time being older says so, once, with the notes at hand", async () => {
  const dir = fresh();
  saveUpdateState(dir, { checkedAt: 0, releases: [], ran: "0.0.1" });
  const host = fakeHost();
  await new SelfUpdate(host).atStartup();
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone, toast.action?.act]), [[`Updated to claude-tsp ${VERSION}`, "success", "notes"]]);
  assert.equal(loadUpdateState(dir).ran, VERSION);
  // The same version again: nothing is said twice.
  const again = fakeHost();
  await new SelfUpdate(again).atStartup();
  assert.deepEqual(again.toasts, []);
});

test("a skipped version is still remembered as newer, and offer leaves it alone", async () => {
  const dir = fresh();
  process.env.CLAUDE_TSP_NO_UPDATE_CHECK = "";
  // Asked for a moment ago: the remembered answer serves, without a request.
  const stored = { checkedAt: Date.now(), releases, ran: VERSION };
  saveUpdateState(dir, { ...stored, skipped: "9.9.9" });
  const skipped = new SelfUpdate(fakeHost());
  await skipped.atStartup();
  assert.equal(calls, 0, "the stored check is recent, so GitHub is not asked");
  assert.equal(skipped.newer.length, 2);
  assert.equal(skipped.offer(), null);

  saveUpdateState(dir, stored);
  const offered = new SelfUpdate(fakeHost());
  await offered.atStartup();
  assert.equal(offered.offer().version, "9.9.9");
  process.env.CLAUDE_TSP_NO_UPDATE_CHECK = "1";
});
