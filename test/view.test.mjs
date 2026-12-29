import assert from "node:assert/strict";
import { test } from "node:test";
import { Conversation } from "../dist/model.js";
import { TextEditor } from "../dist/editor.js";
import { dock, MODES } from "../dist/view/dock.js";
import { approvalPanel, questionPanel, sheet, toastNodes } from "../dist/view/overlays.js";
import { toolNode, agentNode, agentName, scriptOutput, toolTitle, diffHunks } from "../dist/view/tools.js";
import { TranscriptView, greeting, welcome } from "../dist/view/transcript.js";
import { flareCss, paneCss, stylesheet } from "../dist/theme.js";
import { gauge, spark } from "../dist/view/spark.js";

const ctx = () => ({ cwd: "/proj", kinds: new Set(["shell", "json"]), hour12: false, expandAll: false, hideThinking: false, showImages: true, showUsage: false, showCharts: true, compactTools: false, shell: new Map(), fold: new Map(), foldRev: 0, blob: () => undefined, on: { toggle() {}, copy() {}, rewind() {}, editTurn() {}, retry() {}, pickModel() {}, login() {}, openAgent() {}, stopTask() {}, open() {}, shell() {} } });
const find = (node, test) => (test(node) ? node : node.children.map(child => find(child, test)).find(Boolean));
const item = fields => ({ id: "t1", v: 0, at: 0, text: "", kind: "tool", status: "done", ...fields });

test("every Claude Code tool gets a card of its own kind", () => {
  const cases = [
    [{ name: "Bash", args: { command: "ls", description: "List" }, output: "a" }, "Bash", "omp.tool.bash"],
    [{ name: "Read", args: { file_path: "/proj/a.ts" }, details: { file: { content: "x", startLine: 1 } } }, "Read", "omp.tool.read"],
    [{ name: "Edit", args: { file_path: "/proj/a.ts", old_string: "a", new_string: "b" } }, "Edit", "omp.tool.edit"],
    [{ name: "Write", args: { file_path: "/proj/a.ts", content: "x\ny" } }, "Write", "omp.tool.write"],
    [{ name: "Grep", args: { pattern: "foo" }, details: { mode: "files_with_matches", filenames: ["/proj/a.ts"] } }, "Grep", "omp.tool.grep"],
    [{ name: "Glob", args: { pattern: "*.ts" }, details: { filenames: [] } }, "Glob", "omp.tool.glob"],
    [{ name: "WebSearch", args: { query: "tern" }, details: { results: [{ content: [{ title: "T", url: "https://t" }] }, "summary"] } }, "Web search", "omp.tool.websearch"],
    [{ name: "WebFetch", args: { url: "https://t" }, details: { result: "page", code: 200, bytes: 2048 } }, "Fetch", "omp.tool.webfetch"],
    [{ name: "TaskCreate", args: { subject: "do it" } }, "Task", "omp.tool.taskcreate"],
    [{ name: "TodoWrite", args: { todos: [{ content: "a", status: "completed" }] } }, "Todos", "omp.tool.todowrite"],
    [{ name: "AskUserQuestion", args: { questions: [{ question: "Q?", header: "H" }] }, details: { answers: { "Q?": "A" } } }, "Question", "omp.tool.askuserquestion"],
    [{ name: "ExitPlanMode", args: { plan: "# Plan\n- step" } }, "Plan", "omp.tool.exitplanmode"],
    [{ name: "LSP", args: { operation: "goToDefinition", filePath: "/proj/a.ts", line: 3 } }, "LSP", "omp.tool.lsp"],
    [{ name: "mcp__github__create_issue", args: { title: "x" }, output: "{}" }, "github · create issue", "omp.tool.mcp"],
  ];
  for (const [fields, title, role] of cases) {
    const node = toolNode(item(fields), ctx());
    assert.equal(node.props.title, title, fields.name);
    assert.equal(node.props.role, role, fields.name);
    assert.equal(node.props.status, "done");
  }
  assert.equal(toolTitle("ListAgents"), "List agents");
});

test("an edit is drawn from Claude's own patch, and a call awaiting approval says so", () => {
  assert.deepEqual(diffHunks({ structuredPatch: [{ oldStart: 4, newStart: 4, lines: [" a", "-b", "+c", "\\ No newline at end of file"] }] }), [{ oldStart: 4, newStart: 4, lines: [" a", "-b", "+c"] }]);
  const node = toolNode(item({ name: "Write", status: "running", awaiting: true, args: { file_path: "/proj/a", content: "x" } }), ctx());
  assert.equal(node.props.status, "pending");
  assert.equal(node.props.note, "awaiting approval");
});

test("a subagent card carries its model, numbers and a stop button while it runs", () => {
  const node = agentNode(item({ kind: "agent", agentType: "Explore", agentStatus: "running", taskId: "k1", model: "Haiku", activity: "Running ls", stats: { tools: 2, tokens: 900 }, args: { description: "look", prompt: "look around" } }), ctx());
  assert.equal(node.props.name, "Explore");
  assert.equal(node.props.model, "Haiku");
  // The row already shows that a step is under way: the step is named without "Running".
  assert.deepEqual(node.props.tool, { name: "ls" });
  assert.ok(find(node, entry => entry.props.key === "stop"));
});

test("the dock shows the permission mode, the queue and the plan's limits", () => {
  const conv = new Conversation();
  conv.permissionMode = "plan";
  conv.contextWindow = 200000;
  conv.contextTokens = 50000;
  conv.enqueue("next thing", [], "later");
  conv.rateWindows.set("five_hour", { utilization: 0.42, resetsAt: 0 });
  conv.statuses.set("pi-harness", "cache 50%");
  const state = { editor: new TextEditor(), attachments: [], vimMode: "", drawn: null, modelName: "Opus 5.5", modelIcon: "provider:anthropic", effort: "high", reasoning: true, blocked: false, starting: false, activity: "", showTasks: true, stashed: false, blob: () => undefined };
  const actions = new Proxy({}, { get: () => () => undefined });
  const node = dock(conv, state, actions);
  const mode = find(node, entry => entry.props.role === "claude.composer.mode");
  assert.equal(mode.props.tone, MODES.plan.tone);
  assert.ok(find(node, entry => entry.props.role === "omp.queue.item"));
  assert.match(JSON.stringify(find(node, entry => entry.props.key === "rate-five_hour").props.spans), /5h 42%/);
  assert.ok(find(node, entry => entry.props.role === "claude.status.plugin"));
  assert.equal(find(node, entry => entry.props.role === "omp.composer.context").props.label, "25%");
});

test("the approval and question panels list their choices, and a sheet keeps its buttons in the footer", () => {
  const approval = approvalPanel({ title: "Run this command?", details: [], preview: [], choices: [{ id: "yes", label: "Yes", deny: false }, { id: "no", label: "No", deny: true }], selected: "yes", expanded: false }, { take() {}, approve() {}, deny() {}, expand() {} });
  assert.equal(find(approval, entry => entry.props.role === "omp.approval.choices").children.length, 2);
  // On a phone an answer longer than its row, which Tern would cut, is written out in full under the list.
  const saving = "Yes, and don't ask again for Bash(python3 src/calc.py) in this project (just you)";
  const choices = [{ id: "yes", label: "Yes", deny: false }, { id: "s0", label: saving, deny: false }, { id: "tell", label: "No, and tell Claude what to do instead, at some length", deny: true }];
  const base = { title: "Run this command?", details: [], preview: [], choices, selected: "yes", expanded: false };
  const whole = panel => find(panel, entry => entry.props.role === "claude.approval.whole");
  assert.equal(whole(approvalPanel(base, { take() {}, approve() {}, deny() {}, expand() {} })), undefined);
  const phone = whole(approvalPanel({ ...base, room: 41 }, { take() {}, approve() {}, deny() {}, expand() {} }));
  assert.equal(phone.children.length, 1);
  assert.equal(phone.children[0].props.spans.map(span => span.t).join(""), `2  ${saving}`);
  const question = questionPanel({ index: 0, total: 2, header: "Color", question: "Which?", multi: true, options: [{ id: "o0", label: "Red", checked: true }, { id: "other", label: "Other…", checked: false }], selected: "o0", other: null, answered: 0 }, { take() {}, next() {}, back() {}, cancel() {}, edit() {}, undo() {} });
  // A question's options carry the roles Tern draws marks for: a square one when several can be taken, with a
  // check once taken; the option a model recommends says so at the row's end, not in its name.
  assert.equal(find(question, entry => entry.props.key === "choices").props.role, "omp.ask.options");
  assert.equal(find(question, entry => entry.props.key === "o0").props.role, "omp.ask.check");
  assert.equal(find(question, entry => entry.props.key === "o0").props.icon, "check");
  assert.equal(find(question, entry => entry.props.key === "o0").props.tone, "accent");
  assert.equal(find(question, entry => entry.props.key === "other").props.role, "omp.ask.other.check");
  assert.equal(find(question, entry => entry.props.key === "other").props.icon, undefined);
  const single = questionPanel({ index: 0, total: 1, header: "", question: "Which?", multi: false, options: [{ id: "o0", label: "pytest (Recommended)", detail: "The usual one", checked: false }], selected: "o0", other: null, answered: 0 }, { take() {}, next() {}, back() {}, cancel() {}, edit() {}, undo() {} });
  const first = find(single, entry => entry.props.key === "o0").props;
  assert.deepEqual([first.role, first.icon, first.tone, first.label.map(span => span.t).join(""), first.value[0].t], ["omp.ask.option", undefined, undefined, "1  pytest", "Recommended"]);
  assert.equal(find(question, entry => entry.props.key === "next").props.text, "Next");
  const node = sheet("agent", "Head", "lg", [], () => undefined);
  assert.ok(node.slots?.foot || node.props.foot || find(node, entry => entry.props.key === "close"));
});

test("the transcript groups reads, keeps unchanged blocks, and the welcome names the product", () => {
  const conv = new Conversation();
  conv.addUser("hello").confirmed = true;
  for (const id of ["r1", "r2"]) {
    conv.onMessage({ type: "assistant", message: { id: `m-${id}`, model: "x", content: [{ type: "tool_use", id, name: "Read", input: { file_path: `/proj/${id}.ts` } }] }, parent_tool_use_id: null });
    conv.onMessage({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "1\tx" }] }, parent_tool_use_id: null });
  }
  const view = new TranscriptView();
  const first = view.build(conv, ctx());
  assert.deepEqual(first.map(node => [node.kind, node.props.role]), [["card", "omp.user"], ["tool", "omp.tool.read"]]);
  assert.equal(first[1].props.target, "2 files");
  assert.equal(view.build(conv, ctx())[0], first[0]);
  const start = welcome({ name: "Claude Code", version: "1.0.0", claudeVersion: "2.1.0", tip: "tip", account: "Claude Max", greeting: greeting(9), power: "on", fresh: true });
  assert.equal(find(start, entry => entry.props.key === "greeting").props.text, "Good morning");
  assert.equal(find(start, entry => entry.props.key === "facts").props.text, "Claude Code 2.1.0 · claude\u2011tsp 1.0.0 · Claude Max");
  // Ultracode powers Clawd up.
  assert.ok(find(start, entry => entry.props.role === "claude.hero.stage.flare"));
  assert.deepEqual([0, 5, 12, 18, 22].map(greeting), ["Still up?", "Good morning", "Good afternoon", "Good evening", "Working late?"]);
});

test("the stylesheet sets Claude's accent only when asked, and holds nothing Tern refuses", () => {
  assert.match(stylesheet(true), /--accent: var\(--claude\)/);
  assert.match(stylesheet(true), /light-dark\(/);
  assert.doesNotMatch(stylesheet(false), /--accent:/);
  const sheet = stylesheet(false);
  // Tern drops the whole sheet over one rule it refuses, and the look with it. These are the refusals met so far.
  for (const css of [stylesheet(true), stylesheet(false), flareCss(), paneCss({ beside: 416, measure: 600, touch: true })]) {
    assert.doesNotMatch(css, /url\(|position:\s*fixed|@property|@import|clip-path:\s*(polygon|ellipse|circle|path)|padding-inline|margin-inline|color-mix\(in srgb, Canvas|[;{]\s*contain:|[^-\]"]\s~\s|\s\+\s\[/);
  }
  // Ultracode's scene: every layer the start screen makes is drawn by the sheet that travels with it.
  const powered = welcome({ name: "Claude Code", version: "1", claudeVersion: "2", tip: "", account: "", greeting: "hi", power: "on", fresh: true });
  const layers = [];
  (function walk(node) { if (String(node.props.role ?? "").startsWith("claude.ssj.")) layers.push(node.props.role); for (const child of node.children ?? []) walk(child); })(powered);
  assert.ok(layers.length >= 9);
  // Switched off, the power drains on a stage of its own, then the plain stage stands without Clawd's first hop.
  const roles = power => { const out = []; (function walk(node) { if (node.props.role) out.push(node.props.role); for (const child of node.children ?? []) walk(child); })(welcome({ name: "Claude Code", version: "1", claudeVersion: "2", tip: "", account: "", greeting: "hi", power, fresh: power !== "rest" })); return out; };
  assert.ok(roles("spent").includes("claude.hero.stage.cool") && roles("spent").includes("claude.ssj.power") && roles("spent").includes("claude.clawd"));
  assert.ok(flareCss().includes(`[data-role="claude.hero.stage.cool"] [data-role="claude.ssj.power"]`));
  assert.ok(roles("rest").includes("claude.hero.stage.rest") && !roles("rest").some(role => role.startsWith("claude.ssj.")));
  assert.ok(roles("off").includes("claude.hero.stage") && roles("off").includes("claude.hero") && roles("rest").includes("claude.hero.past"));
  for (const role of layers) assert.ok(flareCss().includes(`[data-role="${role}"]`), role);
  // The effort gauge lights more rays the higher the level, and all twelve at max.
  assert.equal(gauge("g", "high").props.role, "claude.gauge.high");
  assert.ok(sheet.includes(`[data-role="claude.gauge.max"] [data-role="claude.ray.11"]`));
  // The spark has a ray for each node the view makes, and every state the view names has its motion.
  const mark = spark("s", "think");
  assert.equal(mark.props.role, "claude.spark.think");
  for (const ray of mark.children) assert.ok(sheet.includes(`[data-role="${ray.props.role}"] {`), ray.props.role);
  for (const state of ["think", "work", "wait", "flare", "warn"]) assert.ok(sheet.includes(`[data-role="claude.spark.${state}"]`), state);
});

test("small things said right: an edit's figures, a run's time, an agent's name, a phone's bar", () => {
  // An edit that only adds shows no `−0`.
  const added = toolNode(item({ name: "Edit", args: { file_path: "/proj/a.ts", old_string: "a", new_string: "a\nb\nc" }, details: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 3, lines: [" a", "+b", "+c"] }] } }), ctx());
  assert.deepEqual(added.props.meta, ["+2"]);
  const both = toolNode(item({ name: "Edit", args: { file_path: "/proj/a.ts", old_string: "a", new_string: "b" }, details: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] } }), ctx());
  assert.deepEqual(both.props.meta, ["+1 −1"]);

  // A finished run's time reads as a duration (`61ms`), and a run with none on record shows none.
  const foot = node => find(node, entry => entry.props.role === "omp.run.foot");
  const ran = toolNode(item({ name: "Bash", args: { command: "ls" }, output: "a", durationMs: 61 }), ctx());
  assert.equal(find(foot(ran), entry => entry.props.role === "omp.run.time").props.text, "61ms");
  const restored = toolNode(item({ name: "Bash", args: { command: "ls" }, output: "a" }), ctx());
  assert.equal(find(foot(restored), entry => entry.props.role === "omp.run.time"), undefined);
  const running = toolNode(item({ name: "Bash", args: { command: "sleep 9" }, status: "running", startedAt: Date.now() - 2000 }), ctx());
  assert.equal(find(foot(running), entry => entry.props.role === "omp.run.time").kind, "elapsed");

  // A subagent with no name of its own is an "Agent"; one with a type or a name goes by it.
  const agent = fields => agentNode(item({ kind: "agent", agentStatus: "done", args: { description: "count" }, ...fields }), ctx());
  assert.equal(agent({}).props.name, "Agent");
  assert.equal(agent({ agentType: "general-purpose" }).props.name, "Agent");
  assert.equal(agent({ agentType: "Explore" }).props.name, "Explore");
  assert.equal(agent({ agentType: "Explore", args: { description: "count", name: "scout" } }).props.name, "scout");
  // On a phone the model's name gives way to the task.
  assert.equal(agent({ model: "Haiku" }).props.model, "Haiku");
  assert.equal(agentNode(item({ kind: "agent", agentStatus: "done", model: "Haiku", args: { description: "count" } }), { ...ctx(), narrow: true }).props.model, undefined);

  // A phone's bar: a short hint while Claude works, and no status line cut to a few letters.
  const conv = new Conversation();
  conv.busy = true;
  conv.statuses.set("pi-harness", "cache 50% step");
  const state = { editor: new TextEditor(), attachments: [], vimMode: "", drawn: null, modelName: "Opus 5.5", modelIcon: "provider:anthropic", effort: "high", reasoning: true, blocked: false, starting: false, activity: "", showTasks: true, stashed: false, tray: false, narrow: false, blob: () => undefined };
  const actions = new Proxy({}, { get: () => () => undefined });
  const wide = dock(conv, state, actions);
  const phone = dock(conv, { ...state, narrow: true }, actions);
  const hint = node => find(node, entry => entry.kind === "editor").props.placeholder;
  assert.match(hint(wide), /Alt\+Enter/);
  assert.equal(hint(phone), "Message Claude while it works");
  assert.ok(find(wide, entry => entry.props.role === "claude.status.plugin"));
  assert.equal(find(phone, entry => entry.props.role === "claude.status.plugin"), undefined);
  // While Claude works there, the task in hand keeps to a few words so that what Claude is doing is not cut to "T…".
  conv.todos = [{ id: "p", name: "", items: [{ id: "1", text: "Refactor the calculator module", status: "active" }] }];
  const hud = (node, more) => find(dock(conv, { ...state, ...more }, actions), entry => entry.props.role === "omp.hud.todo").props.max;
  assert.deepEqual(hud(null, { narrow: true }), { w: "15ch" });
  const thought = more => find(dock(conv, { ...state, ...more }, actions), entry => entry.props.key === "thinking");
  conv.thinkingTokens = 1200;
  assert.equal(thought({ narrow: true }), undefined);
  assert.ok(thought({}));
  assert.equal(hud(null, {}), undefined);
  conv.busy = false;
  assert.equal(hud(null, { narrow: true }), undefined);
  conv.busy = true;
  conv.todos = [];
  assert.ok(thought({ narrow: true }));
  // The model chip gives its chevron's room to the name there.
  const chevron = node => find(find(node, entry => entry.props.role === "omp.composer.model"), entry => entry.kind === "icon" && entry.props.name === "chev");
  assert.ok(chevron(wide));
  assert.equal(chevron(phone), undefined);
});

test("a toast wears the mark of what it says", () => {
  // Tern knows a failure, a notice and, for any other tone, a success with a check: a warning must not wear the check.
  const tone = given => toastNodes([{ id: 1, text: "x", ...(given ? { tone: given } : {}) }])[0].props.tone;
  assert.equal(tone("error"), "error");
  assert.equal(tone("warning"), "info");
  assert.equal(tone("success"), "success");
  assert.equal(tone("info"), undefined);
  assert.equal(tone(undefined), undefined);
});

test("a report's preview line is plain words", async () => {
  const { unmarked } = await import("../dist/view/h.js");
  assert.equal(unmarked("**10** Command: `wc -l src/calc.py` → `10`"), "10 Command: wc -l src/calc.py → 10");
  assert.equal(unmarked("## Result\n- one\n2. two\n> three"), "Result\none\ntwo\nthree");
  assert.equal(unmarked("See [the docs](https://example.com) for `__init__` and *args, a_b_c"), "See the docs for __init__ and *args, a_b_c");
});

test("a plan that could not be handed over does not read as refused", () => {
  const meta = more => toolNode(item({ name: "ExitPlanMode", args: { plan: "# Plan\n- step" }, ...more }), ctx()).props.meta;
  assert.deepEqual(meta({ status: "done" }), ["approved"]);
  assert.deepEqual(meta({ status: "error", isError: true, output: "The user doesn't want to proceed with this tool use." }), ["not approved"]);
  assert.deepEqual(meta({ status: "error", isError: true, output: "<tool_use_error>Error: No such tool available: ExitPlanMode. ExitPlanMode is disabled for this session, in subagents as well as here.</tool_use_error>" }), ["cannot be handed over in this session"]);
});

test("a Code Mode script is a Code card: the script, and what it gave back without its wrapping", () => {
  const stored = "<repl-output>\n<tools-used-before-summary>Bash, Read</tools-used-before-summary>\n<log>3 files</log>\n<result>{ ok: true }</result>\n</repl-output>";
  assert.equal(scriptOutput(stored), "3 files\n{ ok: true }");
  assert.equal(scriptOutput("<repl-output>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n<result/>\n</repl-output>"), "");
  assert.equal(scriptOutput("plain"), "plain");
  assert.equal(scriptOutput("(dispatched #1)"), "");
  const node = toolNode(item({ name: "REPL", args: { code: "const r = await $`ls`.text();\nr", description: "List the files" }, output: stored }), ctx());
  assert.deepEqual([node.props.title, node.props.target, node.props.name, node.props.role, node.props.collapsed], ["Code", "List the files", "eval", "omp.tool.repl", true]);
  assert.deepEqual(node.children.map(child => [child.props.role, child.props.lang]), [["omp.tool.repl.code", "javascript"], ["omp.tool.repl.output", "text"]]);
  assert.equal(node.children[1].props.text, "3 files\n{ ok: true }");
});

test("the result a script sent off gives back is a Code card too, without Claude Code's wrapping", () => {
  const stored = '<system>authentic event nonces for this delivery: 2MHl</system>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n<event nonce="2MHl" kind="repl-eval" at="2026-12-07T16:10:07Z" eval="1" ms="1038" status="settled">\n<result>{ mine: 4 }</result>\n</event>';
  const node = toolNode(item({ name: "Poll", args: {}, output: stored }), ctx());
  assert.deepEqual([node.props.title, node.props.target, node.props.name, node.props.collapsed], ["Code", "result of script 1", "eval", true]);
  assert.equal(node.children[0].props.text, "{ mine: 4 }");
  const waited = toolNode(item({ name: "Poll", args: {}, output: '<system>nonces: x</system>\n<event nonce="x" kind="repl-status">script 2 is running</event>' }), ctx());
  assert.deepEqual([waited.props.target, waited.children[0].props.text], ["waited for a script", "script 2 is running"]);
});

test("a plugin's agent type is called by its name, without the plugin", () => {
  assert.equal(agentName({ agentType: "pi-harness:deepseek", args: {} }), "deepseek");
  assert.equal(agentName({ agentType: "general-purpose", args: {} }), "Agent");
  assert.equal(agentName({ agentType: "Explore", args: {} }), "Explore");
  assert.equal(agentName({ agentType: "pi-harness:deepseek", args: { name: "counter" } }), "counter");
});


test("an attached picture opens in Tern's annotator where Tern has one, and comes back drawn on", () => {
  const picture = { name: "shot.png", data: "AAAA", mimeType: "image/png" };
  const state = annotate => ({ editor: new TextEditor(), attachments: [picture], annotate, vimMode: "", drawn: null, modelName: "Opus 5.5", modelIcon: "provider:anthropic", effort: "high", reasoning: true, blocked: false, starting: false, activity: "", showTasks: true, stashed: false, tray: false, narrow: false, blob: () => "b1" });
  const back = [];
  const actions = new Proxy({}, { get: (_, name) => (name === "marked" ? (index, value) => back.push([index, value]) : () => undefined) });
  const thumb = annotate => find(dock(new Conversation(), state(annotate), actions), entry => entry.kind === "image" && entry.props.key === "thumb");
  assert.equal(thumb(false).props.actions, undefined);
  assert.equal(thumb(true).props.actions.click, "annotate");
  thumb(true).handlers.onChange({ ev: "change", value: { mime: "image/png", data: "BBBB" } });
  assert.deepEqual(back, [[0, { mime: "image/png", data: "BBBB" }]]);
});

test("what Claude writes is read in the session's folder: its paths open there and its commands run there", () => {
  const conv = new Conversation();
  conv.addUser("hello").confirmed = true;
  conv.onMessage({ type: "assistant", message: { id: "m1", model: "x", content: [{ type: "text", text: "See `src/a.ts:2`." }] }, parent_tool_use_id: null });
  const view = new TranscriptView();
  const nodes = view.build(conv, ctx());
  const reply = nodes.map(node => find(node, entry => entry.kind === "md" && String(entry.props.text).includes("src/a.ts"))).find(Boolean);
  assert.equal(reply.props.cwd, "/proj");
});

test("a command running behind the conversation is listed for Tern, which then leaves the pane awake", () => {
  const conv = new Conversation();
  const state = { editor: new TextEditor(), attachments: [], annotate: false, vimMode: "", drawn: null, modelName: "Opus 5.5", modelIcon: "provider:anthropic", effort: "high", reasoning: true, blocked: false, starting: false, activity: "", showTasks: true, stashed: false, tray: false, narrow: false, blob: () => undefined };
  const actions = new Proxy({}, { get: () => () => undefined });
  const listed = () => dock(conv, state, actions).children.filter(node => node.kind === "col" && node.props.role === "omp.hud.jobs");
  assert.equal(listed().length, 0);
  conv.background.set("j1", { id: "j1", type: "local_bash", description: "dev server", startedAt: 0 });
  // Tern looks for the list among the dock's own children, and in it for a job that runs.
  const [list] = listed();
  assert.equal(list.props.hidden, true);
  assert.deepEqual(list.children.map(row => [row.props.role, row.props.status]), [["omp.hud.job", "running"]]);
});
