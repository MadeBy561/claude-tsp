// A stand-in for the app as a feature sees it (`Host`, src/features/host.ts): it keeps what a feature asked of
// it, so a test can say what happened. Give `over` whatever else the feature under test needs.
import { parseArgs } from "../../dist/args.js";
import { TextEditor } from "../../dist/editor.js";
import { Conversation } from "../../dist/model.js";
import { Picker } from "../../dist/picker.js";
import { Preferences } from "../../dist/preferences.js";

export function fakeHost(over = {}) {
  const host = {
    conv: new Conversation(),
    editor: new TextEditor(),
    prefs: new Preferences(),
    launch: parseArgs([]),
    cwd: "/proj",
    picker: null,
    sheet: null,
    field: null,
    completion: null,
    /** Every toast, as `{ text, tone, action }`. */
    toasts: [],
    /** How many times a redraw was asked for. */
    drawn: 0,
    /** What was copied, as `{ text, what }`. */
    copied: [],
    /** What was asked of Claude Code, as `[subtype, payload]`; `replies[subtype]` is what it answers. */
    requests: [],
    replies: {},
    /** The link sheets opened, as `{ id, head, text, url }`. */
    links: [],
    toast(text, tone = "info", action) {
      host.toasts.push({ text, tone, action });
    },
    schedule() {
      host.drawn += 1;
    },
    render() {
      host.drawn += 1;
    },
    copy(text, what) {
      host.copied.push({ text, what });
    },
    openPicker(options) {
      host.picker = new Picker(options);
      return host.picker;
    },
    openField(options) {
      host.field = options;
    },
    closeSheet() {
      host.sheet = null;
    },
    linkSheet(id, head, text, url) {
      host.links.push({ id, head, text, url });
    },
    async load(subtype) {
      return host.cc.request(subtype, {});
    },
    cc: {
      async request(subtype, payload) {
        host.requests.push([subtype, payload]);
        const reply = host.replies[subtype];
        if (reply instanceof Error) throw reply;
        return reply ?? {};
      },
    },
    ...over,
  };
  return host;
}
