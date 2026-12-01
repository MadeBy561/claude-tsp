// `Browse` (src/features/browse.ts): a message to copy, the outline, the prompt history, the todos, an export.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Browse } from "../dist/features/browse.js";
import { fakeHost } from "./fixtures/host.mjs";

// The outline and the copy picker stamp each row with its time of day, as the session's clock settings say.
const hostWith = over => fakeHost({ session: { caps: { hour12: false } }, ...over });

const dirs = [];
after(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "ctsp-test-"));
  dirs.push(dir);
  return dir;
};

test("an empty conversation offers nothing to copy, outline or look back on, and has no tasks", () => {
  const host = fakeHost();
  const browse = new Browse(host);
  browse.copy();
  browse.outline();
  browse.history();
  browse.todos();
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [
    ["Nothing to copy yet", "warning"],
    ["Nothing in the transcript yet", "warning"],
    ["No prompt history yet", "warning"],
    ["No tasks in this session", "warning"],
  ]);
  assert.equal(host.picker, null);
  assert.equal(host.sheet, null);
});

test("the copy picker holds the messages with text, the newest selected, and copies what is chosen", () => {
  const host = hostWith({});
  host.conv.addUser("fix the login bug");
  host.conv.add({ kind: "assistant", text: "It is the token refresh." }, "a");
  host.conv.add({ kind: "assistant", text: "   " }, "a");
  new Browse(host).copy();
  const picker = host.picker;
  assert.equal(picker.options.props.title, "Copy a message");
  assert.deepEqual(picker.items.map(item => [item.label, item.node]), [["fix the login bug", "user"], ["It is the token refresh.", "assistant"]]);
  assert.equal(picker.selected, picker.items[1].id, "the last message is where the picker starts");
  assert.equal(picker.options.searchable, true);

  picker.options.choose(picker.items[0].id, picker);
  assert.equal(host.picker, null);
  assert.deepEqual(host.copied, [{ text: "fix the login bug", what: "Message" }]);
});

test("the outline keeps the landmarks and leaves reads and task calls out, and history dedupes the newest first", () => {
  const host = hostWith({});
  host.conv.addUser("list the files");
  host.conv.add({ kind: "tool", name: "Bash", args: { command: "ls -la" }, status: "done" }, "t");
  host.conv.add({ kind: "tool", name: "Read", args: { file_path: "/x" }, status: "done" }, "t");
  host.conv.add({ kind: "tool", name: "TaskUpdate", args: { taskId: "1" }, status: "done" }, "t");
  host.conv.add({ kind: "error", text: "The API returned 529" }, "e");
  new Browse(host).outline();
  assert.deepEqual(host.picker.items.map(item => [item.label, item.node]), [
    ["list the files", "user"],
    ["Bash  ls -la", "tool"],
    ["The API returned 529", "marker"],
  ]);
  assert.deepEqual(host.picker.items.map(item => item.depth), [undefined, 1, 1]);
  assert.equal(host.picker.items[2].tone, "error");
  assert.equal(host.picker.selected, host.picker.items.at(-1).id, "the newest landmark is selected");

  const historyHost = hostWith({});
  // The history holds the prompts sent, oldest first; a prompt sent twice is listed once, newest first.
  historyHost.editor.history = ["an old prompt", "sent twice", "sent twice", "the newest\nsecond line"];
  new Browse(historyHost).history();
  const picker = historyHost.picker;
  assert.deepEqual(picker.items.map(item => [item.id, item.label]), [["0", "the newest"], ["1", "sent twice"], ["2", "an old prompt"]]);
  assert.equal(picker.selected, "0");
  assert.deepEqual(picker.options.preview("1"), [], "a prompt of one line needs no preview");
  assert.equal(picker.options.preview("0")[0].kind, "code", "a prompt of several lines is drawn in full");
  picker.options.choose("1", picker);
  assert.equal(historyHost.picker, null);
  assert.equal(historyHost.editor.text, "sent twice");
});

test("a conversation with todos draws them in a checklist sheet", () => {
  const host = fakeHost();
  host.conv.todos = [{ id: "p1", name: "Build", items: [{ id: "1", text: "write the parser", status: "active", note: "writing it" }, { id: "2", text: "test it", status: "pending" }] }];
  new Browse(host).todos();
  assert.deepEqual([host.sheet.id, host.sheet.head, host.sheet.size], ["todos", "Tasks", "md"]);
  const checklist = host.sheet.body()[0];
  assert.equal(checklist.kind, "checklist");
  assert.deepEqual(checklist.props.phases, [{ id: "p1", title: "Build", items: [{ id: "p1.1", text: "write the parser", status: "active", note: "writing it" }, { id: "p1.2", text: "test it", status: "pending" }] }]);
});

test("export writes the conversation as Markdown in the folder, and says where", () => {
  const dir = temp();
  const host = fakeHost({ cwd: dir });
  host.conv.sessionId = "abcdef123456";
  host.conv.sessionName = "Login fix";
  host.conv.addUser("why does login fail?");
  host.conv.add({ kind: "assistant", text: "The token expired." }, "a");
  host.conv.add({ kind: "tool", name: "Bash", args: { command: "ls" }, output: "a.txt", status: "done" }, "t");
  const browse = new Browse(host);
  browse.export("");
  const path = join(dir, "claude-session-abcdef12.md");
  const text = readFileSync(path, "utf8");
  assert.match(text, /^# Login fix\n\nSession `abcdef123456`/);
  assert.match(text, /\n## You\n\nwhy does login fail\?\n/);
  assert.match(text, /\nThe token expired\.\n/);
  assert.match(text, /> \*\*Bash\*\* `ls`/);
  assert.match(text, /```\na\.txt\n```/);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Exported to claude-session-abcdef12.md", "info"]]);
  assert.equal(host.toasts[0].action.label, "Copy path");
  host.toasts[0].action.run();
  assert.deepEqual(host.copied, [{ text: path, what: "Path" }]);

  browse.export("notes/out.md");
  assert.throws(() => readFileSync(join(dir, "notes", "out.md"), "utf8"), /ENOENT/, "a missing folder is reported, not created");
  assert.match(host.toasts[1].text, /^Could not export: ENOENT/);
  assert.equal(host.toasts[1].tone, "error");
});
