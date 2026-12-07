/**
 * What only the claude-pi toolkit knows about its routed models: the real
 * context window behind an alias id, and the local model's effort, which its
 * plugin keeps in its own store rather than in Claude Code's settings.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { configDir } from "./paths.js";

/** The alias id the local model is hosted on. */
export const LOCAL_ALIAS = "claude-haiku-4-5";
/** The alias ids the ChatGPT-subscription models are hosted on. */
const CHATGPT_ALIASES = new Set(["claude-opus-5", "claude-opus-4-8", "claude-opus-4-7"]);

function readJson(path: string): Record<string, any> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

/** The toolkit's own directory (account 2 keeps its config elsewhere, the toolkit stays here). */
function toolkit(): string {
  return process.env.CLAUDE_PI_ROOT || join(homedir(), ".claude-pi");
}

/** The context window of the model an alias really runs, or undefined for a real Claude model. */
export function realWindow(model: string): number | undefined {
  const id = model.replace(/\[1m\]$/, "");
  if (id === LOCAL_ALIAS) return Number(readJson(join(toolkit(), "local.json"))?.window) || 1_048_576;
  if (CHATGPT_ALIASES.has(id)) return 272_000;
  return undefined;
}

/** The efforts the local model's server takes. */
export const LOCAL_EFFORTS: readonly string[] = ["low", "high", "max"];

/** The effort the plugin has stored for the local model. */
export function localEffort(): string {
  const dir = join(configDir(), "plugins", "store");
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith("pi-harness_") || !name.endsWith(".json")) continue;
      const store = readJson(join(dir, name));
      const effort = store?.deepseekEffort ?? store?.glmEffort;
      if (typeof effort === "string" && effort) return effort;
    }
  } catch {
    /* no store yet: the plugin's default applies */
  }
  return "max";
}

/** A step's reasoning as the toolkit's plugin kept it: Claude Code stores no thinking a plugin hands it. */
export interface StoredReasoning {
  /** When the step's reply was handed to Claude Code, ms. */
  at: number;
  text: string;
}

/**
 * The reasoning kept for a session's steps, oldest first: the main
 * conversation's, or with `agentId` one subagent's. The plugin writes a file a
 * step under `<toolkit>/reasoning/<session>/`, named for the turn, the step
 * and the agent.
 */
export function storedReasoning(sessionId: string, agentId = ""): StoredReasoning[] {
  if (!/^[\w-]+$/.test(sessionId) || (agentId && !/^[\w-]+$/.test(agentId))) return [];
  const dir = join(toolkit(), "reasoning", sessionId);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  // `<turn uuid>-<step>.json` is the main conversation's, `<turn uuid>-<step>-<agent>.json` an agent's.
  const mine = agentId ? (name: string): boolean => name.endsWith(`-${agentId}.json`) : (name: string): boolean => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+\.json$/.test(name);
  const out: StoredReasoning[] = [];
  for (const name of names) {
    if (!mine(name)) continue;
    const stored = readJson(join(dir, name));
    const at = Date.parse(String(stored?.at ?? ""));
    if (stored && typeof stored.text === "string" && stored.text && Number.isFinite(at)) out.push({ at, text: stored.text });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** How long before its reply is stored a step's reasoning may have been written. */
const REASONING_LEAD = 3000;

/**
 * A stored conversation with its reasoning put back: each note becomes a
 * thinking block at the head of the reply stored right after it. A note with
 * no reply near it (its step was rewound away) is dropped.
 */
export function withReasoning(entries: Record<string, any>[], notes: readonly StoredReasoning[]): Record<string, any>[] {
  if (!notes.length) return entries;
  const replies: { index: number; at: number }[] = [];
  entries.forEach((entry, index) => {
    const at = entry.type === "assistant" && Array.isArray(entry.message?.content) ? Date.parse(String(entry.timestamp ?? "")) : Number.NaN;
    if (Number.isFinite(at)) replies.push({ index, at });
  });
  replies.sort((a, b) => a.at - b.at);
  const out = entries.slice();
  let next = 0;
  for (const note of notes) {
    // The first reply stored from a quarter of a second before the note on: clocks of two processes.
    while (next < replies.length && replies[next]!.at < note.at - 250) next += 1;
    const reply = replies[next];
    if (!reply || reply.at - note.at > REASONING_LEAD) continue;
    next += 1;
    const entry = out[reply.index]!;
    if (entry.message.content.some((block: any) => block?.type === "thinking")) continue;
    out[reply.index] = { ...entry, message: { ...entry.message, content: [{ type: "thinking", thinking: note.text }, ...entry.message.content] } };
  }
  return out;
}
