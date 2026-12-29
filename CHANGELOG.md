# Changelog

## [1.5.0] - 2026-12-29

What Tern's protocol has gained since 0.9.44 and the surface did not use yet.

### Added

- **Draw on a picture before it is sent.** A click on an attached picture's
  thumbnail opens it in Tern's annotator (a pen, a highlighter, arrows,
  boxes, text, a crop); Done puts the drawn-on picture in the attachment's
  place. The rest of the chip still removes it. Where Tern has no annotator
  the chip is as it was.
- **What Claude writes is read in the session's folder.** A path in a reply
  (`src/app.ts:12`) opens the file of the session's folder, and Run on a
  shell code block runs there. Both took the pane's folder, which is another
  one after `/cd` and in a session resumed from another project.

### Fixed

- **A command running in the background keeps its pane awake.** Tern stops
  the program of a pane that sits idle (*Hibernate idle panes*) unless the
  pane's dock lists a running job, and this surface showed its commands as
  tray cards only: a development server or a long build left running in an
  idle tab could be stopped with it. The dock now lists them for Tern as
  well. Nothing on screen changes. (Read from Tern's code; a pane was not
  left idle long enough to see it happen.)

### Changed

- Tern's changes to what it offers (a setting flipped, another window
  attached) are read from the SDK, which now knows them.

## [1.4.6] - 2026-12-29

### Changed

- **Tern's SDK is 1.0.7** (it was 0.2.0). Nothing the surface draws changes.
  What changes is how keys are read, each a fix of Tern's: a key's release
  is no longer read as a second press, a cursor report from the terminal is
  no longer read as a key, a shifted symbol reported by its key types the
  symbol (`!`, not `1`), bytes that are not text are dropped one at a time,
  and an Escape held back by a message that follows it is delivered. Every
  default shortcut reads as it did.

## [1.4.5] - 2026-12-29

Tested with Tern 1.0.6 and Claude Code 2.1.354 (Opus 5.6 and Sonnet 5.6
came with it).

### Fixed

- **A `claude-pi-tsp` pane that Tern put to sleep did not wake.** Tern 1.0.6
  stops the program of an idle pane (*Hibernate idle panes*, on by default)
  and runs it again when the pane is looked at. It takes the session for
  back when the pane's program has the name of the command it ran, and the
  launcher's process was named `node`: the pane stayed grey with a spinner
  for 30 seconds and then had to be restarted by hand. The process now
  carries the launcher's name, and a sleeping pane wakes on its own
  conversation. Panes already asleep wake too once this version is
  installed. `claude-tsp` itself was not affected.

### Changed

- The end-to-end run opens a turn's folded work before it looks for a tool's
  card (Tern 1.0 folds it under a "Worked for …" head), and checks the name
  of the launcher's process: 187 checks. The 1.4.3 and 1.4.4 runs were on
  Tern 0.9.44, not 0.9.41 as their notes said.

## [1.4.4] - 2026-12-07

### Added

- **Code Mode under `claude-pi-tsp`.** Claude Code's Code Mode (experimental
  there: Claude writes a script that makes many tool calls in one step) is
  turned on for a launch with `CLAUDE_PI_CODE_MODE=1`, or for every launch
  with a file named `code-mode` in the toolkit's folder
  (`touch ~/.claude-pi/code-mode`; `CLAUDE_PI_CODE_MODE=0` leaves it off for
  one). It needs Claude Code 2.1.329 or newer, a Claude main model, and a
  toolkit plugin that registers its other models as agent types, which a
  script names them by. A session begun in Code Mode resumes only with Code
  Mode on: Claude Code says so where it is off, and the surface shows it.
- **A script's work is drawn.** While a script runs, Claude Code sends the
  calls it makes and not the script, so they are drawn as the calls they
  are. An agent that a script starts is announced before its call arrives
  (the call comes with the agent's report): it now has its tile and its tray
  card from the announcement, where it showed as an unnamed background task
  and a toast until it was done.
- **A resumed Code Mode session shows its scripts.** A stored session has
  the script itself and what it gave back. It is a **Code** card, folded to
  the script's own description, with the script and its result inside; the
  result of a script that was sent off to run beside the turn is a second
  one. Both were drawn as unknown tools, with Claude Code's wrapping around
  the result.

### Changed

- An agent of a plugin's type is called by the type's name, without the
  plugin's (`deepseek`, not `pi-harness:deepseek`).

## [1.4.3] - 2026-12-07

Three rounds of work in one release: fixes for long sessions and for the
moments Tern or Claude Code stops, what Tern 0.9.40 and 0.9.41 brought, and
a tray for subagents. Tested with Claude Code 2.1.337.

### Added

- **A tray for what runs behind the conversation.** Tern 0.9.40 draws a row
  of live cards joined to the composer's top; the surface now fills it. Each
  subagent and background command under way has a card: its name, what it is
  doing now, its model, how much it has read and its clock. Everything that
  finished is one card. A click looks closer: an agent's task and its last
  calls, a command's last lines of output, the finished agents by name with
  how each ended; from there **Open** shows the agent's conversation in the
  agents pane and **Stop** ends it. Alt+Shift+A moves through the cards by
  keyboard (Tern's own two ↑ would call back your last message here).
  **Tape** lays the work out over time, a lane for
  each agent and command with every call as a span; Enter opens the lane's
  agent, a file's span opens the file. At rest the tray folds to one mark
  over the composer. The finished card counts what ended since claude-tsp
  was opened: the agents of a resumed session's past stay in the agents
  pane, where a session of weeks would otherwise open on "421 finished". On a phone Tern shows it as a chip, which opens the
  agents pane.
- The tray follows Tern's **Agents tray** setting as it is switched, with no
  restart. With it off, or on an older Tern, the chip and the pill stand as
  before.
- **A session comes back when Tern restarts.** Tern now runs again, in the
  tab it was in, whatever program told it how (the Program Resume Protocol,
  OSC 7577; until now it did this for omp alone). The surface tells it: the
  command you started it with, on this conversation once it is stored, in the
  folder the session works in. `/exit` and Ctrl+C twice take the record back,
  so a session you ended stays ended; a tab you closed is forgotten by Tern
  itself. The token Tern gives for this is kept from everything the session
  starts (Claude Code, its commands, your `!` shell), as the protocol asks.

### Changed

- **The composer's agents chip counts only what is working.** It read
  "2 agents" while two worked and "7 agents" at rest, for every agent the
  session ever ran: the same chip, two meanings, and a number that grew all
  day. It now reads "2 working" while they work and is only a door, "Agents",
  at rest; how many ran is in its tooltip and in the pane. (The chip shows
  where Tern draws no tray.)
- A command that a subagent is inside is no longer listed as background work
  of its own: it is that agent's, and its card says so. Nor is a command the
  conversation itself is waiting on, until Ctrl+B sends it to the background.
- **A question's options are drawn as options**, in Tern 0.9.40's own roles
  for a list of them, as omp's new question dialog is. Each has a mark to its
  left, round when one answer is asked for and square when several are,
  filled in Claude's clay once taken; its description runs under it on lines
  of its own, whole, where it used to be cut to what one row holds (on a
  phone, a few words); an option the model recommends says so in a mark at
  the row's end. Before, a question that takes several answers showed no
  checkboxes at all (they were named by icons Tern does not have): only the
  colour of an option's name said it was taken. On a phone the question and
  its counter ("1 of 2") no longer squeeze each other, and the line naming
  keys is left out.
- **A fresh screen opens with Claude's own light.** Since 0.9.40 Tern plays
  omp's intro on any chat's empty screen, at the start and after `/clear`:
  omp's mark in glyphs, crossing the whole pane, over Clawd. On this surface
  that one is put out, and Claude's spark goes out from Clawd instead: twelve
  rays in the theme's colour, once, a second long, kept inside the card on a
  phone. Nothing moves with reduced motion.

### Fixed

- **A turn no longer stops when Tern stops listening.** When Tern stopped
  reading a pane (a phone or a laptop asleep with the tab open, a daemon held
  up), the surface waited on it and Claude Code waited on the surface: a
  command already decided did not run until Tern read again, in one session
  six hours later. The surface no longer waits on the terminal. Claude Code
  works on, nothing is drawn meanwhile, and the screen catches up in one
  frame when Tern is back.
- **Claude Code that crashes is started again in its session.** Claude
  Code does go down now and then in a long session (its runtime crashes while
  collecting garbage). The surface printed the runtime's whole page and
  offered `/new`, which left the conversation. Claude Code is now started
  again in the session it was in, on the same model, mode and effort, and one
  line says so, with what went down with it (the turn under way, agents and
  commands in the background) and the address of the runtime's report. One
  that goes down again within two minutes is left down, with the reason; what
  is sent then starts it once more and goes to it when it is ready.
- **A long session opens again.** A stored session past half a gigabyte
  did not come back on `/resume`: "Could not read the session", and an empty
  conversation. The file was read as one text, which Node refuses at that
  size, and one of a few hundred megabytes took a gigabyte of memory on the
  way. A session is now read a block at a time, whatever its size, and the
  lines Claude Code keeps for itself in it (each request as sent, the file
  backups) are skipped. A session of 1 GB opens in about three seconds.
- **A long session opens on its end.** Resuming drew the whole
  conversation at once: 36 MB in one frame for a session of 5,900 steps,
  with every picture in it. A conversation of more than 900 messages and
  steps now draws its last 600, under a line that says how many came before,
  with **Show earlier** (the stretch before, the reading place kept) and
  **Show all**. `/outline` and the rewind page draw what they jump to.
- **Resuming from `/resume` keeps the session's own model.** The session
  came back on the model of the conversation that was open, not on its own.
  The model chip names it too: started with `--resume` or `--continue`, a
  session read the default's name while its own model answered, and Claude's
  own row could read `Fable` for `Fable 5.2`.
- **Opening a session of 100 MB or more says so** ("Opening a session of
  519 MB…") for the seconds the reading takes, where the screen stood still.
- The resume picker's preview names the model a session comes back on, shows
  no `HEAD` badge for a folder that is not a repository, and marks a title or
  a message it cut with `…`.
- **claude-pi: a resumed conversation shows its thinking again**, in the main
  conversation and in a subagent's. Claude Code stores no reasoning that a
  plugin hands it; the toolkit's plugin keeps each step's in a file of its
  own, and the surface now puts them back where they were.
- The resume picker names and previews a session whose last lines are
  pictures (the end of the file was read too narrowly to find a message).
- A command's time read `61ms` in its pane and `0.0s` in its foot. Both now
  read the same, and a run read back from a saved session shows no time
  rather than a zero.
- An edit that removes nothing no longer shows `−0`.
- The working line said "Running agent: Running …"; a subagent without a
  name was called "agent" (it is an "Agent", or goes by its type); a
  background count ran into its timer ("background8.9s").
- The agents pane named files from the root of the disk; it names them from
  the project, as the transcript does.
- On a phone the composer's hint wrapped onto a second line and offered
  Alt+Enter, and a status line was cut to a few letters ("cach…"). The hint
  is short there and the status line is left out.
- In a narrow column (a phone, or an unfolded one with the agents pane
  beside the conversation) a subagent's model name squeezed its task to two
  letters. The task stays; in the pane the model has a line of its own.
- **What you send while Claude Code is still starting is no longer
  refused.** Enter in the first second or two answered "still starting" and
  left the draft where it was. It is now held and sent the moment the start
  is over, a command or a message alike.
- **On a phone, the approval answer that saves a rule is in sight whole.**
  "Yes, and don't ask again for … in this project" was cut after a few words
  of the rule, and where it would be saved was never shown: a row is one
  line. An answer too long for its row is now written out in full under the
  answers. On the plan's approval, "No, keep planning: tell Claude what to
  change" is the answer and its note, so a phone's row holds the answer.
- **On a phone, every button of a picker can be reached.** A picker's footer
  is one line that neither wraps nor scrolls: in `/permissions` the main
  button was cut at the screen's edge, and in `/plugin` three buttons were
  past it. On a phone the footer's buttons carry short names ("Copy", "Mode",
  "On / off"), and `/plugin` shows the ones of the tab in view (Uninstall and
  On / off under Yours; Install, Add source and Update under Marketplace).
- On a narrow phone the effort gauge in the model chip was crushed onto the
  model's name when the bar ran out of room (a mode with a long name, such as
  Accept edits). The gauge keeps its size, and the chip drops its chevron
  there so more of the name shows.
- On a phone, with a task list, the task in hand took half the working row
  and left "T…" of what Claude is doing. While Claude works the task keeps to
  a few words there, and the count of thought is left out beside it.
- `/hooks` listed each hook as a line of raw JSON: Claude Code names what a
  hook runs differently in its listing now. A row says what the hook runs,
  on which event and matcher, under which condition, and whose it is (the
  plugin by name, or the settings file).
- A warning ("Unknown level", "Nothing to copy") came up with the green check
  of a success: Tern draws a check for any tone it does not know. A warning
  now wears the mark of a notice, and only a failure the warning mark.
- A finished agent's tile showed the first line of its report with the
  Markdown marks in it (asterisks around a bold word, backticks around a
  command): it shows the words.
- claude-pi: setting the local model's effort from the surface (Alt+E, the
  dialog, `/effort`) left a line in the conversation each time, "pi-harness:
  deepseek effort: high", beside the toast that says the same. The line is
  not drawn.
- claude-pi: the toolkit's tool list has no `ExitPlanMode`, so a plan cannot
  be handed over for approval there, and the Plan card read "not approved"
  as if it had been refused. It reads "cannot be handed over in this
  session".
- **Under Tern 0.9.40 the answers of an approval and of a question lost
  their notes.** Each answer's note was cut to an ellipsis ("No …"), the rows
  were only as wide as their labels, and Approve, Submit and the rewind bar's
  "Rewind here" had lost their fill: Tern now lays such a list out at its
  content's width and draws a chat's buttons by tone. The answers run the
  panel's width again with their notes beside them, and the button a panel is
  for is in the accent, the one that refuses in red. A plugin's main button
  has its accent back the same way.
- **The command menu (`/`) keeps to its frame.** For the same reason it was as
  wide as its longest description, which with a skill installed is well past
  the screen: the selected row's highlight ran out of the menu, and the value
  at the end of a row (the model in use, the effort, the mode) was out of
  sight. The list keeps to the menu, and a long description ends in an
  ellipsis.
- **Under Tern 0.9.41, two lines of protocol text were printed into the
  pane** when a session started, and stood there once it ended. Tern now
  answers an opened surface at once (its width, its checkout), and the
  terminal was still echoing what it received. The terminal is put in raw
  mode before the first frame goes out.
- Four marks that never drew, because Tern has no icon by the name they were
  given: `/fork` in the command menu and its picker, the mark of a draft set
  aside with Ctrl+S, the goal's mark in the status bar, and the button that
  opens a plugin's pane. A test now holds every icon name against Tern's set.
- In the agents pane's overview, a tile with a long head ran past the pane's
  edge, and tiles were of unequal width.
- Clawd, the sun and the composer's glow showed through Tern's frosted
  dialogs as orange blurs. They are put out while a picker, a sheet, the
  settings or a dialog is open, and come back as they were when it closes.
- A finished agent's line in the tray shows its report's first line as
  words, without the Markdown marks (as its tile does).

### For those who test

- `CLAUDE_PI_BIN=/path/to/claude claude-pi-tsp` runs the claude-pi toolkit on
  another Claude Code (a newer one, before it is installed).
- `VERIFY_ENV="CLAUDE_TSP_BIN=/path/to/claude" tools/verify.sh` runs the
  end-to-end checks on another Claude Code or in another config folder. The
  run also removes the reasoning folders its claude-pi sessions leave behind.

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
