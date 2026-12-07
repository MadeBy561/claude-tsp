import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Tern draws nothing for an icon name it does not know, and says nothing: a question's checkboxes were named
// "square" and "check-square" and never drew. These are the 208 names of Tern 0.9.40 (its
// docs, "Icon names") and the aliases the surface relies on, each seen drawn.
const ICONS = [
  "activity align-center align-justify align-left align-right app-btop app-bun app-claude app-codex app-deno",
  "app-docker app-go app-hammer app-helix app-hermes app-htop app-java app-node app-omp app-python app-ruby app-rust",
  "app-vim arrow-down arrow-left arrow-right arrow-up back bell binary blur bold bolt box braces brain branch",
  "broadcast bug canvas cart chart check cherry chev chev-r chev-up clipboard clock code columns commit compass copy",
  "corner-down-right cpu cursor database diagram diff doc dock-down dock-left dock-right dock-up download eraser",
  "expand eye eye-off fast-forward fetch file file-code file-image file-pdf file-plus files fit flame flow folder",
  "folder-go folder-minus folder-open folder-plus footprints forward frame-next frame-prev funnel funnel-x gauge gear",
  "globe grid grip hash help history image inbox info ink italic kanban key key-round keyboard laptop layers",
  "lightbulb link list list-checks lock log-in log-out logo markdown merge message mic minimize minus monitor moon",
  "more newspaper note open palette path-insert pause peek pen pi-mark pin pip pip-bl pip-exit pip-tl pip-tr play",
  "plug plus power prompt pull push puzzle rebase redo reel repeat revert rewind rocket run save scale scissors",
  "search selection send server share shield shield-alert shrink sidebar slash slash-circle sliders sort-x sparkle",
  "split split-down stack stash stethoscope stop sun swap tabs-h tabs-v tag terminal tern timer trash tree type",
  "underline undo unified user users vector vibrate wand warn wave wrench x x-circle zoom-in zoom-out",
].flatMap(line => line.split(" "));
const ALIASES = "agent agents appearance context edit error export goal model package plan refresh session settings sparkles warning".split(" ");

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []));
}

test("every icon the surface names is one Tern has", () => {
  const known = new Set([...ICONS, ...ALIASES]);
  const unknown = [];
  for (const file of sources("src")) {
    const text = readFileSync(file, "utf8");
    // `icon: "name"`, either arm of `icon: test ? "a" : "b"`, and the name of an icon node.
    const named = [...text.matchAll(/\bicon: (?:[^,}"]*\? )?"([a-z0-9-]+)"(?: : "([a-z0-9-]+)")?/g), ...text.matchAll(/h\("icon", \{[^}]*?\bname: (?:[^,}"]*\? )?"([a-z0-9-]+)"(?: : "([a-z0-9-]+)")?/g)];
    for (const match of named) for (const name of [match[1], match[2]]) if (name && !known.has(name)) unknown.push(`${file}: ${name}`);
  }
  assert.deepEqual(unknown, []);
});
