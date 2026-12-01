# Changelog

## [1.4.0] - 2026-12-01

Nothing you see or do changes in this release: the source was reorganised.

### Changed

- **The controller is no longer one class of 6,316 lines.** `src/app.ts` held
  every command next to the session, the keys and the drawing. What the
  commands do now lives in `src/features/`, a class for each kind: the model,
  effort and mode (`dials.ts`); resuming, forking and the tree (`sessions.ts`);
  the rewind page; subagents and background work; Claude Code's own
  configuration; plugins; the ways through a conversation; the sheets that
  tell; remote control and subtasks; the GitHub and provider setups; updates
  of claude-tsp; the settings screen. The choices you make for the surface are
  a class of their own (`src/preferences.ts`). `app.ts` is 2,956 lines and
  keeps the session, focus, keys, drawing and the list of commands.
- **Each feature says what it uses of the app.** A feature reaches the
  controller only through one interface (`Host`, in `src/features/host.ts`),
  and its first lines name the members it needs, so what a piece of code can
  touch is read off its head and can be stood in for in a test.

### How it was checked

- The code was moved by a script, not retyped. A second script, written
  apart from the first, compared every one of the 327 members of the old
  class with where it is now: 197 stayed, 130 moved, each the same character
  for character once a `this.…` is read back to what it meant. Three comments
  were corrected and seven declarations given a line of description; no
  statement was changed.
- All 178 end-to-end checks pass, line for line as they did on 1.3.1.
- A stored conversation was reopened in 1.3.1 and in this version, 49 screens
  were opened in each (the pickers, sheets and dialogs, the rewind page, the
  settings pages, the agents pane), and after each the whole document was
  compared element by element: tag, class, text and position. All 49 are
  identical, 35,958 elements in all.
- 55 unit tests were added for the features, each against a stand-in for the
  app (`test/fixtures/host.mjs`): 145 in all.

What that does not cover: paths that neither the end-to-end checks nor the
49 screens walk, such as signing in and rare error branches. They were moved
by the same script and passed the same comparison, but were not run.

### Removed

- Two declarations nothing used: a colour constant the stylesheet spells out
  itself (`CLAY`), and a type (`ToolStatus`).

### Fixed

- The end-to-end check "a prompt suggestion is offered" failed outside the
  surface: Claude Code withholds suggestions while the account's usage is not
  in the clear, unless told otherwise. The check now tells it so; the surface
  is unchanged.
- The end-to-end run lost whole sections on Tern 0.9.40: started four at a
  time, Tern opens its control socket later than the three seconds the
  harness allowed, and the command that starts the program under test went
  nowhere. `tools/serve.sh` waits for the socket.

## [1.3.1] - 2026-11-17

### Fixed

- **A tab no longer looks busy for as long as the session is open.** Tern
  shows a program that says nothing about itself as a command still running:
  the name on its tab and in the sidebar shimmers until it exits. claude-tsp
  said nothing, so the shimmer never stopped. It now reports its state as
  oh-my-pi does, in the Program Status Protocol (OSC 7501): at rest, working
  (a turn, a compaction, a retry, a `!command`, a subagent still running
  behind a finished turn), waiting on you (an approval, a question, a form
  from an MCP server, each with what it asks), finished, or failed with the
  reason. Tern's tab, sidebar and inbox follow: still at rest, shimmering
  while it works, marked when it needs you. A turn you stop leaves the
  session at rest, not failed. The record is taken back when the session
  ends, and while another program has the pane (`/tui`, your editor).

- **The tab's icon is Claude's.** Tern chooses a pane's icon by the name a
  program gives it. claude-tsp gave a name Tern does not know, so its tab and
  sidebar row carried the star Tern draws for an unknown agent. It now names
  itself as Claude Code, and gets Claude's own mark, with the status dot on
  it.

### Added

- **The tab is named for the session.** Its title is the session's name
  (Claude Code's own, or `/rename`), and until it has one, the first thing
  you asked, as the session list shows it. Several sessions can then be told
  apart in the tab strip and the sidebar. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1`
  leaves the title alone, as it does for Claude Code.
- **The tab follows the session's folder.** Moving the session with `/cd`,
  or resuming one from another project, tells Tern where it now works
  (OSC 7), as a shell does at each prompt.

## [1.3.0] - 2026-11-16

The surface gets a look of its own. Until now it was styled as oh-my-pi's is,
with Claude's clay as the accent. The colours still come from the Tern theme;
the identity is in shape and motion.

### Added

- **Clawd on the start screen.** The creature from Claude Code's own start
  screen, redrawn pixel for pixel, stands in front of a slow sun of twelve
  rays in the theme's accent, over a greeting for the hour. It replaces the
  clay tile and wordmark, and the dot grid Tern draws behind a fresh composer.
  Once a conversation starts it is a still header.
- **Claude's spark as the working indicator.** Its rays breathe while Claude
  thinks and it turns while a tool runs, in place of the starburst. The same
  spark marks working subagents in the composer's chip.
- **The effort gauge.** The model chip shows the effort level as the spark
  itself: more rays lit the higher the level, all twelve burning at `max`.
  A Claude model needs no separate logo beside it; other makers' models keep
  theirs.
- **Ultracode powers Clawd up.** Switching Ultracode on from the start screen
  plays a transformation (dust, a flash, then an aura in pixel art with
  lightning), and switching it off plays it down. The working spark and the
  composer's light turn gold while it is on.
- **The composer's own light.** One colour pooled under the card, swelling
  while Claude works as a line gathers along the lower edge, in place of the
  four-colour aurora. Send becomes a disc of the accent once there is a draft.
- `tools/verify.sh` runs its sections side by side: the full end-to-end run
  takes about four minutes instead of fifteen, and `tools/verify.sh NAME…`
  runs chosen sections. A section that stops early counts as a failure.

### Fixed

- The permission-mode pill sat a few pixels high and shorter than the model
  chip beside it since 1.2.1. Both are now the same height on one line.
- On a narrow composer (a phone) Tern dropped the whole group of Claude's
  chips, so the mode, including Bypass, was not shown at all. The group now
  always stays and the model's name shortens instead.

## [1.2.1] - 2026-11-16

### Fixed

- When the pane loses focus, Tern folds the composer to a one-line caption.
  The permission-mode pill stayed lit on top of that caption, most visibly a
  red "Bypass" over the pane's title; the Ultracode and agents chips would
  have done the same. They now fade out with the rest of the bar and come
  back when the pane is focused again (#1).

## [1.2.0] - 2026-11-16

Subagents get a pane of their own, and `/effort` becomes the dialog Claude
Code draws, with Ultracode.

### Added

- **The agents pane.** A chip in the composer counts the session's subagents;
  clicking it, Alt+A, an agent's card or `/agents` opens the pane.
  - The overview shows every agent at once: the ones at work with their last
    steps live, the finished ones with the first lines of their report.
  - A tile opens that agent's own conversation, which follows the newest
    output while the agent works. Back and previous/next stay pinned above it;
    Stop, Copy report and Full view sit below.
  - Where it goes follows the width: beside the conversation on a desktop or
    a tablet (the conversation moves over), a drawer from the bottom on a
    phone, which steps aside while an approval or a question is open.
- **The effort dialog.** `/effort` opens a track from Faster to Smarter with
  the model's levels under it, laid out as Claude Code's own. ←/→ move, Enter
  confirms and saves the level as the default for new sessions, S keeps it to
  this session, Esc cancels. `max` is never saved as a default.
- **Ultracode.** Tab in the effort dialog, or `/effort ultracode on|off`,
  switches it for the session, and a chip in the composer shows it is on. It
  works with every effort level and stays on when the level changes.
- `/effort auto` leaves the level to the model.
- A local model (claude-pi) gets the same dialog with its own levels.

### Changed

- Full view of a subagent takes the whole pane and the agents pane steps
  aside while it is open.
- A subagent's prompt no longer offers rewind and edit: they act on the main
  conversation only.
- On a pane about a phone wide, the composer drops the tokens-per-second
  figure so the model, mode and agents chips keep their labels.

## [1.1.0] - 2026-11-16

claude-tsp now keeps itself up to date, and watches whether Claude Code still
speaks what it relies on.

### Added

- `/update`: updates claude-tsp itself (the Tern surface, not Claude Code). It
  shows what every release since yours changed and installs the newest. A
  clone of the repository is moved to the release tag and rebuilt; a copy
  installed with `npm install -g` gets the release's tarball. A clone that is
  not on `main`, or has changes of its own, is left alone and the command to
  run is shown. A build that fails puts the version you had back.
- A check for a newer release once a day, with a note among the composer's
  facts when there is one. Nothing is installed until you say so. "Check for
  updates" in `/settings` (or `CLAUDE_TSP_NO_UPDATE_CHECK=1`) turns it off. The
  request goes to `api.github.com` with the version you run, nothing else.
- "Restart now" after an update: the new version starts in the same pane on
  the same conversation, and says what changed.
- `claude-tsp --check-compat`: asks a Claude Code for every control request
  the surface relies on and checks the fields it reads (`--bin <path>`,
  `--json`). The session it starts has a config directory of its own: no
  sign-in, no prompt, nothing of yours read or written.
- `/doctor` has the same check behind "Check the surface".
- A daily `claude-code-compat` workflow runs the check against the newest
  Claude Code on npm and opens an issue when it fails.
- `package.json` records the Claude Code range a release was checked with
  (`claudeCode.minimum`, `claudeCode.tested`). A Claude Code older than the
  minimum gets a warning at start.

### Fixed

- The welcome header fits a pane as narrow as a phone: the wordmark stays
  beside the logo and the version line shortens instead of being clipped (#2).
- A subagent's report no longer starts with Claude Code's
  `<tools-used-before-summary>` note, in the card, the transcript sheet and
  "Copy report" (#3).
- `tools/verify.sh` runs the checkout it is in, not the installed copy.

## [1.0.0] - 2026-11-15

A new claude-tsp, written from scratch in TypeScript on Tern's SDK. It replaces
the Python adapter that mirrored a hidden terminal UI (retired).

- Drives Claude Code over its stream-json control protocol instead of scraping
  a pty: token streaming, exact tool results, permission requests by id.
- Transcript: streamed Markdown and thinking, cards for every tool (Bash with
  the command pane, Read groups, Edit and Write diffs, Grep, Glob, web search
  and fetch, tasks, questions, plans, LSP, MCP), subagents with live nested
  transcripts, compaction, `!command` runs, images.
- Dock: working row, task list, queue, context meter, model and effort chip,
  permission-mode pill, plan limits, plugin status texts.
- Dialogs: tool approvals with a native preview and Claude Code's "don't ask
  again" choices, AskUserQuestion, plan approval, MCP elicitation.
- Sessions: resume across projects, continue, clear, rewind with file restore,
  fork from a message, the session tree, branch, rename, export.
- Thinking on/off, side questions (`/btw`), hook activity and failures, prompt
  suggestions.
- Sign-in and sign-out dialogs over `claude auth`; an auth error offers the sign-in.
- Native `/doctor`, `/hooks`, `/memory` and `/plugin`; `/statusline` draws
  Claude Code's configured status line in the composer.
- Shell trace and replay: `!commands` always, Claude's Bash calls with `/trace`.
- `/keybindings`, `/terminal-setup`.
- Settings → Turns: Auto-compact, Auto-retry, and what Enter does while Claude
  works. `/ide` lists IDEs running the extension.
- `/tree` can summarize the branch it leaves; a jump onto an abandoned branch
  goes to where it forked.
- `tools/verify.sh`: 156 end-to-end checks in headless Tern.
- Sheets and pickers: models, effort, mode, context, usage, status, agents,
  background work, MCP servers, permission rules, skills, output styles,
  outline, copy, prompt history, settings, keys.
- Plugin UI: attaches to Claude Code as a host and draws what plugins render
  (band above the composer, panes, buttons, notifications, log lines); `/widgets`.
- Native `/install-github-app`, `/sandbox`, `/remote-control`, `/feedback`,
  `/release-notes`, `/stats`, `/upgrade`, `/privacy-settings`; a plugin
  marketplace tab with install and uninstall; permission rules added and
  removed; hook settings opened in `$EDITOR`.
- Native `/diff`, `/cd`, `/background`, `/subtask`, `/workflows`, `/rate-limit-options`,
  `/setup-bedrock`, `/setup-vertex`, `/install-slack-app`, `/mobile`, `/stickers`, `/radio`;
  keys for effort up and down, fast mode and stop-all; Claude Code's switches in `/settings`.
- The transcript column takes the composer's width; the rewind page, the sign-in
  dialog and the error banner follow it. Settings dropdowns open by click and key.
- A subagent's hand-back is shown as its report. `/context` uses a routed model's
  real window. Session and tree titles are the first real prompt, without Markdown marks.
- An explicit Ask mode survives a restart of Claude Code.
- `/tui` hands the pane to Claude Code's own terminal UI for anyone who wants it.
- `claude-pi-tsp`: the same surface over the claude-pi toolkit.
- Claude identity on any Tern theme: clay accent, spark mark, mode pill.
