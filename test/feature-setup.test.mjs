// `Setup` (src/features/setup.ts): Amazon Bedrock set up, left alone, and switched off again.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Setup } from "../dist/features/setup.js";
import { fakeHost } from "./fixtures/host.mjs";

// The provider settings go in the user's settings file: a temp config folder stands in for the real one.
const root = mkdtempSync(join(tmpdir(), "ctsp-setup-"));
const config = join(root, "config");
process.env.CLAUDE_CONFIG_DIR = config;
const settings = join(config, "settings.json");
const cwd = join(root, "project");
const restarts = [];
const setupHost = over =>
  fakeHost({
    cwd,
    restart: async (state, transcript) => restarts.push({ state, transcript }),
    ...over,
  });
const env = () => (existsSync(settings) ? JSON.parse(readFileSync(settings, "utf8")).env : undefined);
after(() => rmSync(root, { recursive: true, force: true }));

test("a provider question that is dismissed writes no settings and starts nothing again", async () => {
  const picked = [];
  const host = setupHost({ pickOne: async (props, items) => (picked.push({ props, items }), null) });
  await new Setup(host).provider("bedrock");
  assert.equal(picked.length, 1);
  assert.equal(picked[0].props.title, "Amazon Bedrock");
  assert.equal(picked[0].props.subtitle, "Not in use: Claude Code calls Anthropic directly");
  assert.deepEqual(picked[0].items.map(item => [item.id, item.label]), [["set", "Use Amazon Bedrock"], ["cancel", "Cancel"]]);
  assert.deepEqual(host.toasts, []);
  assert.equal(existsSync(settings), false, "no settings file was made");
  assert.deepEqual(restarts, []);
});

test("Bedrock is set up with the answers given, and the session starts again on it", async () => {
  const answers = ["us-east-1", "", "us.anthropic.claude-sonnet"];
  const asked = [];
  const host = setupHost({
    pickOne: async () => "set",
    askText: async options => (asked.push(options.title), answers.shift()),
  });
  await new Setup(host).provider("bedrock");
  assert.deepEqual(asked, ["Amazon Bedrock: AWS region", "Amazon Bedrock: AWS profile", "Amazon Bedrock: Model pin"]);
  assert.deepEqual(env(), { AWS_REGION: "us-east-1", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_MODEL: "us.anthropic.claude-sonnet" }, "the empty optional answer is left out");
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Amazon Bedrock is set up", "success"]]);
  assert.equal(restarts.length, 1);
  assert.match(restarts[0].state.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(restarts[0].transcript, null);
  assert.deepEqual(host.copied, []);
});

test("a required answer left empty stops the setup, and so does a file that would not change", async () => {
  const kept = readFileSync(settings, "utf8");
  const before = restarts.length;
  const missing = setupHost({ pickOne: async () => "set", askText: async () => "  " });
  await new Setup(missing).provider("bedrock");
  assert.deepEqual(missing.toasts.map(toast => [toast.text, toast.tone]), [["AWS region is needed", "warning"]]);
  assert.equal(readFileSync(settings, "utf8"), kept, "the settings file was not touched");
  assert.equal(restarts.length, before);

  // The answers are the ones already in the settings file: there is nothing to restart for.
  const answers = { "Amazon Bedrock: AWS region": "us-east-1", "Amazon Bedrock: AWS profile": "", "Amazon Bedrock: Model pin": "us.anthropic.claude-sonnet" };
  const same = setupHost({ pickOne: async () => "set", askText: async options => answers[options.title] });
  await new Setup(same).provider("bedrock");
  assert.deepEqual(env(), { AWS_REGION: "us-east-1", ANTHROPIC_MODEL: "us.anthropic.claude-sonnet", CLAUDE_CODE_USE_BEDROCK: "1" });
  assert.deepEqual(same.toasts.map(toast => [toast.text, toast.tone]), [["Nothing changed", "info"]]);
  assert.equal(same.toasts[0].tone, "info");
  assert.equal(restarts.length, before);

  // In use already: the question offers to stop, and stopping clears every key it set.
  const off = setupHost({ pickOne: async (props, items) => (assert.deepEqual(items.map(item => item.id), ["set", "off", "cancel"]), assert.equal(props.subtitle, "In use · us-east-1 · us.anthropic.claude-sonnet"), "off") });
  await new Setup(off).provider("bedrock");
  // Every key the provider needs goes; the model pin is not the provider's, so it stays.
  assert.deepEqual(env(), { ANTHROPIC_MODEL: "us.anthropic.claude-sonnet" });
  assert.deepEqual(off.toasts.map(toast => [toast.text, toast.tone]), [["Amazon Bedrock is off", "success"]]);
  assert.equal(restarts.length, before + 1);
});
