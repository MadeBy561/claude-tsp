import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Conversation, DRAWN_AT_OPEN } from "../dist/model.js";
import { listSessions, readEntries } from "../dist/sessions.js";
import { TranscriptView } from "../dist/view/transcript.js";

const scratch = fn => {
  const dir = mkdtempSync(join(tmpdir(), "claude-tsp-sessions-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** A stored conversation of `turns` questions, each answered in `steps` messages. */
const stored = (turns, steps = 1) => {
  const entries = [];
  let parent = null;
  for (let turn = 0; turn < turns; turn += 1) {
    entries.push({ type: "user", uuid: `u${turn}`, parentUuid: parent, message: { role: "user", content: `question ${turn}` } });
    parent = `u${turn}`;
    for (let step = 0; step < steps; step += 1) {
      const uuid = `a${turn}.${step}`;
      entries.push({ type: "assistant", uuid, parentUuid: parent, message: { id: uuid, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: `answer ${turn}.${step}` }] } });
      parent = uuid;
    }
  }
  return entries;
};

test("a transcript is read whole when its lines are longer than a block and run across blocks", () =>
  scratch(dir => {
    const path = join(dir, "s.jsonl");
    // 9 MB in one line (a picture), an accent that a block's edge could split, and a last line with no newline.
    const picture = "é".repeat(4_500_000);
    const lines = [{ type: "user", uuid: "u1", text: "first" }, { type: "user", uuid: "u2", picture }, { type: "assistant", uuid: "a1", text: "after ✓" }, { type: "user", uuid: "u3", text: "last" }];
    writeFileSync(path, `${lines.map(line => JSON.stringify(line)).join("\n")}`);
    const entries = readEntries(path);
    assert.deepEqual(entries.map(entry => entry.uuid), ["u1", "u2", "a1", "u3"]);
    assert.equal(entries[1].picture.length, picture.length);
    assert.equal(entries[1].picture, picture);
    assert.equal(entries[2].text, "after ✓");
  }));

test("a transcript's bookkeeping and its broken lines are left out", () =>
  scratch(dir => {
    const path = join(dir, "s.jsonl");
    writeFileSync(path, [JSON.stringify({ type: "user", uuid: "u1" }), JSON.stringify({ type: "api-request-blob", hash: "x", message: "…" }), "", '{"type":"assistant","uuid":"a1","te', JSON.stringify({ type: "file-history-snapshot", messageId: "m" }), JSON.stringify({ type: "custom-title", customTitle: "Named" })].join("\n") + "\n");
    assert.deepEqual(readEntries(path).map(entry => entry.type), ["user", "custom-title"]);
  }));

test("a short stored conversation is drawn whole", () => {
  const conv = new Conversation();
  conv.loadEntries(stored(40, 2));
  assert.equal(conv.items.length, 120);
  assert.equal(conv.drawnFrom, null);
  assert.equal(conv.drawnStart(), 0);
});

test("a long stored conversation opens on its end, at a message of the user's", () => {
  const conv = new Conversation();
  conv.loadEntries(stored(700, 2));
  assert.equal(conv.items.length, 2100);
  const start = conv.drawnStart();
  assert.equal(conv.items[start].kind, "user");
  assert.ok(conv.items.length - start >= DRAWN_AT_OPEN && conv.items.length - start < DRAWN_AT_OPEN + 3, `drew ${conv.items.length - start}`);
  // The view draws a head naming what is left out, then only the drawn part.
  const on = {};
  const nodes = new TranscriptView().build(conv, { cwd: "/", kinds: new Set(), hour12: false, expandAll: false, hideThinking: false, showImages: true, compactTools: false, showCharts: false, showUsage: false, shell: new Map(), fold: new Map(), foldRev: 0, blob: () => undefined, on });
  assert.equal(nodes[0].props.key, "earlier");
  assert.equal(nodes[1].props.key, conv.items[start].id);
  assert.ok(JSON.stringify(nodes[0].children.map(child => child.props)).includes(`${start.toLocaleString("en-US")} earlier`));
});

test("Show earlier draws the stretch before, Show all the whole conversation", () => {
  const conv = new Conversation();
  conv.loadEntries(stored(700, 2));
  const first = conv.drawnStart();
  conv.showEarlier();
  const second = conv.drawnStart();
  assert.ok(first - second >= DRAWN_AT_OPEN && first - second < DRAWN_AT_OPEN + 3, `stepped ${first - second}`);
  assert.equal(conv.items[second].kind, "user");
  conv.showEarlier(Number.POSITIVE_INFINITY);
  assert.equal(conv.drawnFrom, null);
  assert.equal(conv.drawnStart(), 0);
});

test("a jump to an item that is not drawn draws from its message on; one that is drawn changes nothing", () => {
  const conv = new Conversation();
  conv.loadEntries(stored(700, 2));
  const start = conv.drawnStart();
  conv.showItem(conv.items[start + 5].id);
  assert.equal(conv.drawnStart(), start);
  const answer = conv.items[301];
  assert.equal(answer.kind, "assistant");
  conv.showItem(answer.id);
  assert.equal(conv.drawnStart(), 300);
  assert.equal(conv.items[300].kind, "user");
});

test("one turn longer than the window is cut inside it, and a new conversation forgets the cut", () => {
  const conv = new Conversation();
  conv.loadEntries(stored(1, 2000));
  assert.equal(conv.items.length - conv.drawnStart(), DRAWN_AT_OPEN);
  // Messages that arrive are drawn after the cut, which stays where it was.
  const from = conv.drawnFrom;
  conv.addUser("more");
  assert.equal(conv.drawnFrom, from);
  conv.reset();
  assert.equal(conv.drawnFrom, null);
  assert.equal(conv.drawnStart(), 0);
});

test("reasoning the toolkit kept is put back at the head of the reply stored right after it", async () => {
  const { storedReasoning, withReasoning } = await import("../dist/pi.js");
  scratch(dir => {
    const before = process.env.CLAUDE_PI_ROOT;
    process.env.CLAUDE_PI_ROOT = dir;
    try {
      const folder = join(dir, "reasoning", "s1");
      mkdirSync(folder, { recursive: true });
      const turn = "02783df5-86e0-4b18-8ff9-6178f1e31c73";
      const note = (name, at, text) => writeFileSync(join(folder, name), JSON.stringify({ text, at, turnId: turn, index: 0, agentId: null, sid: "s1" }));
      note(`${turn}-0.json`, "2026-11-17T01:00:00.000Z", "first thought");
      note(`${turn}-1.json`, "2026-11-17T01:00:10.000Z", "second thought");
      note(`${turn}-2.json`, "2026-11-17T01:05:00.000Z", "a thought whose step was rewound away");
      note(`${turn}-3-ab9b776febdf760db.json`, "2026-11-17T01:00:00.000Z", "an agent's thought");
      writeFileSync(join(folder, "broken.json"), "{");
      assert.deepEqual(storedReasoning("s1").map(entry => entry.text), ["first thought", "second thought", "a thought whose step was rewound away"]);
      assert.deepEqual(storedReasoning("s1", "ab9b776febdf760db").map(entry => entry.text), ["an agent's thought"]);
      assert.deepEqual(storedReasoning("no-such-session"), []);
      assert.deepEqual(storedReasoning("../s1"), []);

      const reply = (uuid, parentUuid, timestamp, content) => ({ type: "assistant", uuid, parentUuid, timestamp, message: { id: uuid, role: "assistant", model: "claude-haiku-4-5", content } });
      const entries = [
        { type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-11-17T00:59:50.000Z", message: { role: "user", content: "go" } },
        reply("a1", "u1", "2026-11-17T01:00:00.010Z", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
        { type: "user", uuid: "r1", parentUuid: "a1", timestamp: "2026-11-17T01:00:05.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
        reply("a2", "r1", "2026-11-17T01:00:10.000Z", [{ type: "text", text: "done" }]),
      ];
      const merged = withReasoning(entries, storedReasoning("s1"));
      assert.deepEqual(merged[1].message.content.map(block => block.type), ["thinking", "tool_use"]);
      assert.equal(merged[1].message.content[0].thinking, "first thought");
      assert.deepEqual(merged[3].message.content.map(block => block.type), ["thinking", "text"]);
      // The entries handed in are left as they were.
      assert.deepEqual(entries[1].message.content.map(block => block.type), ["tool_use"]);
      const conv = new Conversation();
      conv.loadEntries(merged);
      assert.deepEqual(conv.items.map(item => item.kind), ["user", "thinking", "tool", "thinking", "assistant"]);
      assert.equal(withReasoning(entries, []), entries);
    } finally {
      if (before === undefined) delete process.env.CLAUDE_PI_ROOT;
      else process.env.CLAUDE_PI_ROOT = before;
    }
  });
});

test("a session's row says the model that answered last, no branch outside a repository, and marks a title it cut", () =>
  scratch(dir => {
    const folder = join(dir, "projects", "-work-x");
    mkdirSync(folder, { recursive: true });
    const long = `${"word ".repeat(40)}end`;
    const lines = [
      { type: "user", uuid: "u0", cwd: "/work/x", gitBranch: "HEAD", message: { role: "user", content: long } },
      { type: "assistant", uuid: "a0", parentUuid: "u0", gitBranch: "HEAD", message: { id: "a0", role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text: "first" }] } },
      { type: "assistant", uuid: "a1", parentUuid: "a0", gitBranch: "HEAD", message: { id: "a1", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "a notice" }] } },
    ];
    writeFileSync(join(folder, "s1.jsonl"), `${lines.map(line => JSON.stringify(line)).join("\n")}\n`);
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = dir;
    try {
      const [row] = listSessions("/work/x");
      assert.equal(row.model, "claude-haiku-4-5");
      assert.equal(row.branch, "");
      assert.equal(row.title.length, 110);
      assert.ok(row.title.endsWith("…"));
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
    }
  }));
