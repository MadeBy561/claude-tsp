// `Config` (src/features/config.ts): the output style and the MCP servers, as Claude Code reports and takes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Config } from "../dist/features/config.js";
import { fakeHost } from "./fixtures/host.mjs";

test("with no output style to offer, the command says so and asks Claude Code nothing", () => {
  const host = fakeHost({ outputStyles: [] });
  const config = new Config(host);
  config.outputStyle("");
  config.outputStyle("Concise");
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [
    ["No output styles are available", "warning"],
    ["No output styles are available", "warning"],
  ]);
  assert.equal(host.picker, null);
  assert.deepEqual(host.requests, []);
});

test("the styles picker shows every style with the one in use selected, and choosing one saves it", async () => {
  const host = fakeHost({ outputStyles: ["default", "Explanatory", "Concise"], outputStyle: "default" });
  new Config(host).outputStyle("");
  const picker = host.picker;
  assert.equal(picker.options.props.title, "Output style");
  assert.deepEqual(picker.items.map(item => [item.id, item.label, item.detail]), [
    ["default", "default", "Claude completes coding tasks efficiently and concisely"],
    ["Explanatory", "Explanatory", "Claude explains its choices and the codebase's patterns"],
    ["Concise", "Concise", "Short answers"],
  ]);
  assert.equal(picker.selected, "default");
  assert.deepEqual(picker.view().current, ["default"]);

  await picker.options.choose("Concise", picker);
  assert.equal(host.picker, null);
  assert.deepEqual(host.requests, [["update_settings", { source: "localSettings", settings: { outputStyle: "Concise" } }]]);
  assert.equal(host.outputStyle, "Concise");
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Output style: Concise", "info"]]);
  assert.equal(host.drawn, 1);
});

test("a style named on the command line is applied without a picker, case aside, and a refusal is a toast", async () => {
  const host = fakeHost({ outputStyles: ["default", "Concise"], outputStyle: "default", replies: { update_settings: new Error("no such key") } });
  const config = new Config(host);
  config.outputStyle("concise");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.picker, null);
  assert.deepEqual(host.requests, [["update_settings", { source: "localSettings", settings: { outputStyle: "Concise" } }]]);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["no such key", "error"]]);
  assert.equal(host.outputStyle, "default", "a style Claude Code refused is not taken as the one in use");

  // A name that is not one of them leaves the picker to say which are.
  host.requests.length = 0;
  config.outputStyle("bogus");
  assert.deepEqual(host.picker.items.map(item => item.id), ["default", "Concise"]);
  assert.deepEqual(host.requests, []);
});

test("no MCP server configured is a toast, and the servers Claude Code reports fill the picker", async () => {
  const empty = fakeHost({ mcp: [], replies: { mcp_status: {} } });
  await new Config(empty).mcp();
  assert.deepEqual(empty.toasts.map(toast => [toast.text, toast.tone]), [["No MCP servers are configured. `claude mcp add` adds one.", "warning"]]);
  assert.equal(empty.picker, null);
  assert.deepEqual(empty.requests, [["mcp_status", {}]]);

  const servers = [
    { name: "fs", status: "connected", transport: "stdio", scope: "user", tools: [{ name: "read" }, { name: "write" }] },
    { name: "db", status: "failed", source: "project" },
  ];
  const host = fakeHost({ mcp: [], replies: { mcp_status: { mcpServers: servers } } });
  const config = new Config(host);
  await config.mcp();
  const picker = host.picker;
  assert.equal(picker.options.props.title, "MCP servers");
  assert.deepEqual(picker.items.map(item => [item.id, item.detail, item.dot, item.facts.tools]), [
    ["fs", "connected · stdio · user", "success", "2"],
    ["db", "failed · project", "error", ""],
  ]);
  assert.deepEqual(host.mcp, [{ name: "fs", status: "connected" }, { name: "db", status: "failed" }], "the session's own list is brought up to date");
  assert.deepEqual(picker.options.actions.map(action => action.id), ["reconnect", "toggle", "close"]);

  await picker.options.choose("fs", picker);
  assert.deepEqual(host.requests.slice(1), [["mcp_reconnect", { serverName: "fs" }], ["mcp_status", {}]]);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Reconnected fs", "info"]]);
});

test("a hook's row says what it runs and where it comes from, in either shape Claude Code has listed hooks in", async () => {
  const host = fakeHost({
    replies: {
      get_hooks_listing: {
        hooks: [
          { event: "PostToolUse", matcher: "Bash", source: "pluginHook", sourceLabel: "Plugin hooks (~/.claude/plugins/*/hooks/hooks.json)", pluginName: "guard@official", type: "command", displayText: 'sh "hooks.sh" push', commandText: 'sh "hooks.sh" push', condition: "Bash(git push *)" },
          { event: "Stop", sourceLabel: "User settings", displayText: "notify-send done" },
          { hookEvent: "SessionStart", command: "echo hi", scope: "project" },
        ],
        eventCatalog: [{ name: "Stop", summary: "When a turn ends" }],
      },
    },
  });
  await new Config(host).hooks();
  assert.deepEqual(host.picker.items.filter(item => item.group === "hooks").map(item => [item.label, item.detail]), [
    ['sh "hooks.sh" push', "PostToolUse · matcher Bash · if Bash(git push *) · plugin guard"],
    ["notify-send done", "Stop · User settings"],
    ["echo hi", "SessionStart · project"],
  ]);
});
