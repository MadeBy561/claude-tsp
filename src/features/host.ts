/**
 * What a feature may use of the app.
 *
 * The app (`App`, in `../app.ts`) owns the session with Claude Code, the conversation, the focus and the drawing.
 * Everything a command does beyond that lives in a class of its own in this folder, and reaches the app only
 * through `Host`: each class names the members it needs (`Pick<Host, …>`), so what it can touch is in its first lines.
 */
import type { Session, Surface } from "@stencil-hq/tern";
import type { Launch, SpawnState } from "../args.js";
import type { Claude } from "../cc.js";
import type { TextEditor } from "../editor.js";
import type { FileIndex } from "../files.js";
import type { Keymap } from "../keymap.js";
import type { Conversation, Queued } from "../model.js";
import type { Picker, PickerOptions } from "../picker.js";
import type { Preferences } from "../preferences.js";
import type { BlockRegion } from "../region.js";
import type { Attachment } from "../view/dock.js";
import type { Node, ViewCtx } from "../view/h.js";
import type { Completion, PickerItem, Toast } from "../view/overlays.js";
import type { Vim } from "../vim.js";
import type { Config } from "./config.js";
import type { Dials } from "./dials.js";
import type { Rewind } from "./rewind.js";
import type { SelfUpdate } from "./selfupdate.js";
import type { Sessions } from "./sessions.js";

/** A model, as Claude Code lists it. */
export interface ModelInfo {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAdaptiveThinking?: boolean;
  supportsFastMode?: boolean;
  supportsAutoMode?: boolean;
}

/** A slash command: the surface's own (it has `run`), or one Claude Code runs itself. */
export interface Command {
  name: string;
  description: string;
  icon: string;
  hint?: string;
  /** Shown at the row's end: the current value. */
  value?: () => string;
  /** A local command; absent for the ones Claude Code runs itself. */
  run?: (args: string) => void | Promise<void>;
}

/** A text dialog: what it asks, the line or lines to type in, and what takes the answer. */
export interface Field {
  title: string;
  detail: string;
  link?: string;
  placeholder: string;
  multiline: boolean;
  editor: TextEditor;
  done(value: string | null): void;
}

/** A sheet over the conversation: its head, a body drawn anew with every frame, and the buttons under it. */
export interface Sheet {
  id: string;
  head: string;
  size: "sm" | "md" | "lg" | "full";
  body(): (Node | null)[];
  extra?: () => (Node | null)[];
}

/** The completion popup: what is being completed, the matches, and the one under the cursor. */
export interface CompletionState {
  kind: "command" | "file";
  /** Where the completed token starts in the draft. */
  from: number;
  items: Completion[];
  selected: number;
}

/** The app, as the features see it. */
export interface Host {
  /** The conversation: what was said and done, and the session's facts (its model, mode and effort, whether a turn runs). */
  readonly conv: Conversation;
  /** The composer's text. */
  readonly editor: TextEditor;
  /** The connection to Tern, and what that Tern can draw. */
  readonly session: Session;
  /** The surface the conversation is drawn on. */
  readonly surface: Surface;
  /** The Claude Code process that runs. */
  readonly cc: Claude;
  /** The arguments this was started with. */
  readonly launch: Launch;
  /** The folder the session works in. */
  cwd: string;
  /** The transcript region, reconciled block by block instead of through the SDK's whole-view diff. */
  readonly main: BlockRegion;
  /** That folder's files, for `@` completion. */
  files: FileIndex;
  /** The models Claude Code offers. */
  readonly models: ModelInfo[];
  /** The picker value of the model in use (`opus`, `claude-…`). */
  modelValue: string;
  /** The commands Claude Code runs itself, skills among them. */
  readonly remote: Command[];
  /** The kinds of subagent Claude Code can start. */
  readonly agentTypes: { name: string; description: string; model?: string }[];
  /** The account, as Claude Code reports it. */
  readonly account: Record<string, any>;
  /** The output style in use. */
  outputStyle: string;
  /** The output styles there are. */
  readonly outputStyles: string[];
  /** The MCP servers, and how each stands. */
  mcp: { name: string; status: string }[];
  /** The plugins loaded in this session. */
  readonly plugins: { name: string; path?: string; source?: string; version?: string }[];
  /** The status-line command Claude Code is configured with (empty: none). */
  readonly statusLineCommand: string;
  /** When that command was last run; 0 has it run at the next chance. */
  statusLineAt: number;
  /** The version of Claude Code that runs. */
  readonly claudeVersion: string;
  /** The process is being replaced (resume, rewind, fork): its exit is expected. */
  swapping: boolean;
  /** The blocks the user folded or unfolded, by item. */
  readonly fold: Map<string, boolean>;
  /** Bumped when the way blocks are drawn changes, so that they are built again. */
  foldRev: number;
  /** Set to start claude-tsp again once this surface has closed: the arguments to start it with. */
  relaunch: string[] | null;
  /** Extended thinking is switched off for this session (Alt+T). */
  thinkingOff: boolean;
  /** The composer's vim keys. */
  readonly vim: Vim;
  /** The picker that is open, if any. */
  picker: Picker | null;
  /** The approvals waiting for an answer: a feature only needs to know whether there are any. */
  readonly approvals: readonly unknown[];
  /** The questions waiting for an answer, likewise. */
  readonly questions: readonly unknown[];
  /** The text dialog that is open, if any. */
  field: Field | null;
  /** The sheet that is open, if any. */
  sheet: Sheet | null;
  /** The completion popup under the composer, if any. */
  completion: CompletionState | null;
  /** The images and files attached to the message being written. */
  attachments: Attachment[];
  /** The node Tern was last told has the focus; `undefined` has it told again. */
  focus: string | null | undefined;
  /** The key bindings. */
  keymap: Keymap;
  /** The last fatal error shown, so that the same one is not said twice. */
  lastError: string;
  /** Sends the stylesheet, again when the theme changed. */
  applyStyles(): void;
  /** Starts a `claude` process and reads what the surface needs from it; with `transcript`, the stored conversation is drawn first (up to `leaf`). */
  start(state: SpawnState, transcript?: string | null, leaf?: string): Promise<void>;
  /** Replaces the running process: a resume, a rewind, a fork, or a restart after the TUI had the session. */
  restart(state: SpawnState, transcript: string | null, leaf?: string): Promise<void>;
  /** Starts the session's process again as it stands (a setting that Claude Code reads only at start changed). */
  respawn(): Promise<void>;
  /** The model and effort the session runs on, as Claude Code resolved them. */
  refreshSettings(asked?: string | null): Promise<void>;
  /** The row of the model in use, among `models`. */
  modelInfo(): ModelInfo | undefined;
  /** A model as people name it: `Fable 5.2`, or the label a custom row gives it. */
  modelName(model?: ModelInfo | undefined): string;
  /** The icon of a model's provider. */
  modelIcon(model?: ModelInfo | undefined): string;
  /** Whether the session runs on claude-pi's local model. */
  local(model?: ModelInfo | undefined): boolean;
  /** The effort levels a model takes. */
  levels(model?: ModelInfo | undefined): string[];
  /** What fills the context window, from Claude Code's own count. */
  refreshContext(force?: boolean): Promise<void>;
  /** Runs the configured status-line command, and has its first line drawn among the composer's facts. */
  runStatusLine(): void;
  /** Ends the session and closes the surface. */
  quit(by?: "user" | "end"): Promise<void>;
  /** Redraws soon; many changes in one tick make one frame. */
  schedule(): void;
  /** The account in a few words: the plan or the provider, and the organization. */
  accountLine(): string;
  /** What the transcript's blocks are drawn with: the display choices, and what their buttons do. */
  viewCtx(): ViewCtx;
  /** Draws now. */
  render(): void;
  /** A short note at the pane's edge, with a button if `action` is given. */
  toast(text: string, tone?: Toast["tone"], action?: Toast["action"]): void;
  /** Copies through the terminal's clipboard (OSC 52). */
  copy(text: string, what?: string): void;
  /** Every slash command: the surface's own, and Claude Code's. */
  commands(): Command[];
  /** Sends the composer's text, or `explicit`, as the user's message. */
  submit(explicit?: string, priority?: Queued["priority"]): Promise<void>;
  /** Sends a slash command for Claude Code to run; its echo is the user's row. */
  sendCommand(text: string): void;
  /** Stops the turn that runs. */
  interrupt(): Promise<void>;
  /** Stops a background task or a subagent. */
  stopTask(taskId: string, what: string): Promise<void>;
  /** Opens a file in the user's editor in this pane; false when there is no editor to run. */
  editFile(path: string): Promise<boolean>;
  /** Hands the pane to another program and takes it back when it exits. */
  external(bin: string, args: string[], env?: Record<string, string>, note?: string): Promise<void>;
  /** Hands the session to Claude Code's own terminal UI, on the same conversation, and takes it back when it exits. */
  tui(args: string): Promise<void>;
  /** Opens a picker; one that was open is closed first. */
  openPicker(options: PickerOptions): Picker;
  /** Asks Claude Code for what a sheet shows; `null` when it failed or the user moved on meanwhile. */
  load(subtype: string, timeout?: number): Promise<any | null>;
  /** Opens a text dialog; `done` gets what was typed, or null when it was closed. */
  openField(options: { title: string; detail?: string; link?: string; placeholder: string; multiline: boolean; text: string; done(value: string | null): void }): void;
  /** Closes the sheet that is open. */
  closeSheet(): void;
  /** A picker as a question: the chosen id, or null when it was closed. */
  pickOne(props: Record<string, unknown>, items: PickerItem[], selected?: string): Promise<string | null>;
  /** A text dialog as a question: what was typed, or null when it was closed. */
  askText(options: { title: string; detail?: string; link?: string; placeholder: string; multiline?: boolean; text?: string }): Promise<string | null>;
  /** A sheet that says something and offers a page to open. */
  linkSheet(id: string, head: string, text: string, url: string, more?: () => (Node | null)[]): void;
  /** Runs `claude` with this session's own arguments and returns what it printed. */
  claudeCli(args: string[], timeout?: number): Promise<{ ok: boolean; stdout: string; stderr: string }>;
  /** What the user set for this surface, kept between sessions. */
  readonly prefs: Preferences;
  /** The model, the effort, the permission mode, extended thinking. */
  readonly dials: Dials;
  /** Resuming, starting anew, branching, naming, going back to an earlier message. */
  readonly sessions: Sessions;
  /** The rewind page. */
  readonly rewind: Rewind;
  /** Claude Code's own configuration: MCP servers, permission rules, hooks, memory, the sandbox. */
  readonly config: Config;
  /** Updates of claude-tsp itself. */
  readonly update: SelfUpdate;
}
