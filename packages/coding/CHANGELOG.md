# Changelog

## [Unreleased]

## [0.69.0] - 2026-12-30

- Release in lockstep with pi-roundtable 0.69.0 (task card menus, checked new tasks, permanent delete and reply cards); no package-specific behavior changes.

## [0.68.2] - 2026-12-28

- Release in lockstep with pi-roundtable 0.68.2 (the phone's bottom bar and the conversation's end around the on-screen keyboard); no package-specific behavior changes.

## [0.68.1] - 2026-12-27

- Release in lockstep with pi-roundtable 0.68.1 (vault card place and test folders); no package-specific behavior changes.

## [0.68.0] - 2026-12-27

- Release in lockstep with pi-roundtable 0.68.0 (Vault notes); no package-specific behavior changes.

## [0.67.1] - 2026-12-27

- Release in lockstep with pi-roundtable 0.67.1 (guest entry over https and clearer Space cards); no package-specific behavior changes.

## [0.67.0] - 2026-12-26

- Release in lockstep with pi-roundtable 0.67.0 (knights ask the Space Builder, daily totals in Spaces); no package-specific behavior changes.

## [0.66.1] - 2026-12-26

- Release in lockstep with pi-roundtable 0.66.1 (Spaces, tagged as 0.66.0 and never published); no package-specific behavior changes.

## [0.66.0] - 2026-12-26

- Release in lockstep with pi-roundtable 0.66.0 (Spaces: small tools of an owner's own, made by a built-in helper); no package-specific behavior changes.

## [0.65.0] - 2026-12-24

- Release in lockstep with pi-roundtable 0.65.0 (Knights work with the owner's notes, and a note card in the chat); no package-specific behavior changes.

## [0.64.0] - 2026-12-23

- Release in lockstep with pi-roundtable 0.64.0 (schedules and delegation in task conversations); no package-specific behavior changes.

## [0.63.0] - 2026-12-23

- Release in lockstep with pi-roundtable 0.63.0 (A steadier web app with a pocket notebook); no package-specific behavior changes.

## [0.62.0] - 2026-12-22

### Added

- Hosts can opt in to managed approval for `repo_push` and `connector_remove` by supplying provider evidence and registering a source. A push approval applies only to the reported commit and destination, and a removal approval cannot transfer to a new connector with the same name. Tools can use `ToolTurn.managed` to recheck an approval after a wait, just before acting.
- `CodingPresentation.changeReport` now accepts an optional fourth argument so hosts can tailor instructions to whether the turn came from a handoff and whether an agent is present.

### Changed

- `repo_task_cancel` and `CodingDesk.cancel` now require a task UUID (`taskId`) instead of a number, so an old cancellation cannot stop a different task after a restart. Use the UUID from `repo_task_list` or `CodingDesk.start` and reload open Settings pages. The desk explains when integration has started or a task is already stopping. During shutdown, runs still integrating or stopping get the host's grace period to report. A worker that finished before integration keeps its original report if shutdown prevents the merge.

### Fixed

- `repo_task_cancel` now confirms cancellation without saying it stopped a worker that had already finished and was waiting for integration.
- Coding workers keep uncommitted changes even when they made no commits or Git hides untracked files. The report names the retained branch and worktree and explains why cleanup stopped. Pass the original `WorkerTree` from `addWorktree` to `integrate` or `removeWorktree`, not a copy. Cleanup refuses to delete a moved branch. Check `Integration.cleanup` for cleanup failures even when the merge succeeded.
- Add `shell.query` to `autonomy.yolo.allow` to let yolo approve queries such as `sudo --version` and `git config --list --name-only` without approving privileged commands or credential reads. With that setting, deleting a GitHub repository, removing Docker volumes, or clearing the workspace requires confirmation by default (`shell.major-delete`), even when yolo may approve routine cleanup. The host, runner and coding worker use the same setting. Callers that use `holdChain` directly can set `HoldContext.bashEffects` to `true` to get the same classifications.
- Cancelling a coding task after the worker finishes but before integration keeps the worker's report and explains why its branch was not merged. While cancellation is pending, `repo_task_cancel` no longer promises a report or gives a premature commit count.
- The `Service.abort` documentation now explains how to request the shutdown grace period when work is already stopping or only cleanup remains.

### Security

- Coding workers started from task conversations now ask for approval on held calls even when the conversation has yolo mode on.

## [0.61.0] - 2026-12-16

- Release in lockstep with pi-roundtable 0.61.0 (Task conversations, resumable history and live status cards); no package-specific behavior changes.

## [0.60.0] - 2026-12-15

### Added

- `AGENT_INBOX` provides an `AgentInbox` for handing a person's request or an untrusted system report to a permanent agent. Its `deliver` method takes an `InboxMessage` and returns an `InboxReceipt` without waiting for the receiving turn. The inbox checks a handoff before posting, and the router checks again when the turn starts. The handoff and any `repo_task` it starts keep the sender's identity without using the receiving room's yolo mode. `SessionContext.byMessage()` and `messageSource()` distinguish a chat message from a schedule, handoff or remote relay without changing late approvals.
- Pi sandbox hosts can use `SandboxReports` with `SandboxReportOptions` to send environment reports through the inbox. Each channel can send 20 reports per rolling day, and the tool suppresses duplicates for 10 minutes.

## [0.59.0] - 2026-12-13

- Release in lockstep with pi-roundtable 0.59.0 (Discord progress and scoped stop controls); no package-specific behavior changes.

## [0.58.0] - 2026-12-13

- Release in lockstep with pi-roundtable 0.58.0 (webchat pi-better-show blocks); no package-specific behavior changes.

## [0.57.1] - 2026-12-11

- Release in lockstep with pi-roundtable 0.57.1; no package-specific behavior changes.

## [0.57.0] - 2026-12-08

- Release in lockstep with pi-roundtable 0.57.0 (Unified turn assembly: channel-context images reach the turn, read_attachment reads images and channel files by id); no package-specific behavior changes.

## [0.56.0] - 2026-12-06

- Release in lockstep with pi-roundtable 0.56.0 (web chat stamps client calls with their send id); no package-specific behavior changes.

## [0.55.1] - 2026-12-05

- Release in lockstep with pi-roundtable 0.55.1; no package-specific behavior changes.

## [0.55.0] - 2026-12-03

- Release in lockstep with pi-roundtable 0.55.0 (sandbox: opt-in shell and network for Pi channels); no package-specific behavior changes.

## [0.54.1] - 2026-12-03

- Release in lockstep with pi-roundtable 0.54.1 (webchat ignores late answers to settled calls); no package-specific behavior changes.

## [0.54.0] - 2026-12-03

- Release in lockstep with pi-roundtable 0.54.0 (runner container, per-selection image tool, Discord polls, shared preset); no package-specific behavior changes.

## [0.53.6] - 2026-11-29

- Release in lockstep with pi-roundtable 0.53.6 (model image limits and client call auditing); no package-specific behavior changes.

## [0.53.5] - 2026-11-24

- Release in lockstep with pi-roundtable 0.53.5 (pi-better-show 0.8.0: diagram colours, alt text, wide-diagram scroll); no package-specific behavior changes.

## [0.53.4] - 2026-11-21

- Release in lockstep with pi-roundtable 0.53.4; no package-specific behavior changes.

## [0.53.3] - 2026-11-20

- Release in lockstep with pi-roundtable 0.53.3 (web: desktop frame stays in place, trimmed all features); no package-specific behavior changes.

## [0.53.2] - 2026-11-19

- Release in lockstep with pi-roundtable 0.53.2; no package-specific behavior changes.

## [0.53.1] - 2026-11-18

- Release in lockstep with pi-roundtable 0.53.1 (a reply's reference names the channel of the message it quotes); no package-specific behavior changes.

## [0.53.0] - 2026-11-18

- Release in lockstep with pi-roundtable 0.53.0; no package-specific behavior changes.

## [0.52.3] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.3 (a turn the shutdown cuts before it answers leaves its message; claims without stop are stopped through the runtime); no package-specific behavior changes.

## [0.52.2] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.2 (catch-up promises only what routing refuses; every waiting message refused at shutdown; configurable abort grace and refusal cap); no package-specific behavior changes.

## [0.52.1] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.1 (Discord catch-up answers drain-time messages once); no package-specific behavior changes.

## [0.52.0] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.0 (Discord catch-up of messages missed during a restart); no package-specific behavior changes.

## [0.51.2] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.2 (attachment text keeps caller bytes, bounded PDF worker, card form merges only changed fields); no package-specific behavior changes.

## [0.51.1] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.1 (card form privacy, forms first, attachment text); no package-specific behavior changes.

## [0.51.0] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.0 (card presses answer first; attachment metadata and DISCORD.readAttachment); no package-specific behavior changes.

## [0.50.2] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.2 (late card answer keeps its thread); no package-specific behavior changes.

## [0.50.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.1 (channel context conversation callback guarded; sandbox refuses it); no package-specific behavior changes.

## [0.50.0] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.0 (per-conversation channel context); no package-specific behavior changes.

## [0.49.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.49.1 (starter review fixes); no package-specific behavior changes.

## [0.49.0] - 2026-11-16

- Release in lockstep with pi-roundtable 0.49.0 (channel context can include a thread's opening message); no package-specific behavior changes.

## [0.48.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.48.1 (Voice links recover when they stop hearing after a resume; the turn note no longer discourages ask_user cards); no package-specific behavior changes.

## [0.48.0] - 2026-11-15

- Release in lockstep with pi-roundtable 0.48.0 (opt-in Discord voice); no package-specific behavior changes.

## [0.47.3] - 2026-11-13

- Release in lockstep with pi-roundtable 0.47.3 (chat home: knight rows mark their Yolo and long-running modes); no package-specific behavior changes.

## [0.47.2] - 2026-11-11

- Release in lockstep with pi-roundtable 0.47.2; no package-specific behavior changes.

## [0.47.1] - 2026-11-11

- Release in lockstep with pi-roundtable 0.47.1; no package-specific behavior changes.

## [0.47.0] - 2026-11-11

### Changed

- `typebox` is pinned at 1.4.6 (was 1.3.37), here and in the projects `roundtable init` generates, which carry the same pin.

## [0.46.0] - 2026-11-10

### Fixed

- `DEFAULT_TOOL_TEXT` is frozen at every depth, so writing into it throws instead of changing the wording of every later `coding()` in the process; a spread of it, as the README shows, still composes.

## [0.45.2] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.2 (chat home: one accent badge for every agent picture, pins drag again); no package-specific behavior changes.

## [0.45.1] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.1 (chat home: Home leads the list, group figures under the bar); no package-specific behavior changes.

## [0.45.0] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.0 (Places reads, chat-first home, other-comments note); no package-specific behavior changes.

## [0.44.1] - 2026-11-09

- Release in lockstep with pi-roundtable 0.44.1 (SVG attachments shown inline, sandboxed); no package-specific behavior changes.

## [0.44.0] - 2026-11-09

### Fixed

- Two coding workers that start at once on one repository no longer fail now and then with `fatal: failed to read .git/worktrees/1/commondir`, which ended one of the tasks before its worker ran. Git lists every linked worktree while it adds, removes or prunes one and fails on a folder another such call is still writing, so the desk now makes, removes and prunes the worktrees of one clone one at a time.

## [0.43.0] - 2026-11-09

### Added

- `pi-roundtable-coding` exports `DEFAULT_TOOL_TEXT`, the shipped description and argument text of every repository tool, so a host sets `toolText` for only the wording that differs and sees what an upgrade changed. The `presentation` hooks `list`, `changeReport`, `taskStarted` and `taskQueued` now receive the package's own text as a last argument, so a host can append to it instead of replacing it.
- `pi-roundtable-drawing` takes a `toolText` option, the same for its five tools, and exports `DEFAULT_DRAWING_TOOL_TEXT`; unset text keeps the package wording, and a tool or argument the plugin does not have stops the start.

### Fixed

- A deploy no longer cuts a coding worker short without a word. The shutdown drain (`drainSeconds`, now up to 14,400) waits for the desk's running workers and for reports still being delivered. A service can now tell the drain began (`Service.beginDrain()`): the coding desk then starts no queued task, reports each as "not started: host restarting, dispatch again after restart", and refuses `repo_task` with the same message. At the limit the drain calls the new `Service.abort()` before `stop()`, and the desk stops each worker with SIGTERM (the worker saves its tracked changes in a `wip:` commit, `stopGraceMs` of 5 seconds before SIGKILL), keeps its branch and worktree unmerged, and reports where they are.
- A coding worker that is cancelled or runs out of time is killed at once and its branch is never merged into the clone, even when its worktree is clean; the report names the kept branch and worktree. Only a host shutdown saves a `wip:` commit. `CodingDesk.stop()` stops workers the same way and waits at most `stopWaitMs` (15 seconds) for reports.
- New `QueuePort.finishing(task)` (absent on an older host): a queue task started inside it, and what it awaits, is admitted although the host is shutting down, until the drain ends. The coding plugin delivers every report through it, so the report of a worker that ends during the drain is no longer refused with "the host is shutting down". After the abort grace the host tells the turns still running in the queue to stop once more, so a report turn begun during the grace cannot run past the drain.
- A coding worker that gets SIGTERM from outside the desk (a `systemctl kill`, a cgroup-wide stop, a manual `kill`) still saves its `wip:` commit but now reports a `stopped` failure; the desk refuses to merge that run, keeps its branch and worktree, and says so in the report. A run that already timed out is reported as timed out even when `interrupt()` or `stop()` lands afterwards.

## [0.42.0] - 2026-11-08

### Added

- A coding worker's yolo mode never approves a call whose class ends in `.yolo-never` (`YOLO_NEVER_CLASS`), even when `autonomy.yolo.allow` names it, matching the core yolo approver.

## [0.41.0] - 2026-11-08

### Added

- A coding task can be cancelled. `repo_task_cancel { repo, id, reason? }` drops a queued task before it runs, or stops a running worker the way a timeout does, closing the held actions it waited on; the stopped worker's commits stay on its branch and worktree, not merged into the clone, and its report says "cancelled by <name>" and names both. `repo_task_list { repo? }` lists running and queued tasks. An agent sees and cancels its own tasks, an owner any. The Settings page "Coding workers" lists the tasks with an owner-only Cancel action. `CodingDesk.cancel(id, by)` answers a `CancelResult` and `CodingDesk.tasks()` lists the tasks; `REPO_TOOLS` and `RepoToolName` gain the two names, and the `repo_task` result mentions `repo_task_cancel`.

## [0.40.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.40.0 (interactive blocks answered in the app, and chats that cannot show them say so); no package-specific behavior changes.

## [0.39.1] - 2026-11-08

### Fixed

- With `settingsInDatabase: true` the stored worker limit is read when the coding-desk service starts, not during setup, so `Roundtable.check()` (which refuses a database query in setup) passes and the host boots.

## [0.39.0] - 2026-11-08

### Added

- The owner sets the coding workers' host-wide limit on the web app's Settings page ("Coding workers", owner only), which shows the running and queued counts; a save applies at once. `CodingDesk.setMaxWorkers(n)` (1 to 64) starts queued tasks in order when raised and lets running workers finish when lowered; `CodingDesk.workers()` reads the counts. With `settingsInDatabase: true` the limit is kept in the `coding_settings` table and wins over `maxWorkers` at setup; `CODING_SETTINGS_MIGRATION` lets a host that wraps `coding()` declare its migration. `maxWorkers` now refuses more than 64. The page ships zh-TW wording, and `presentation.messages` rewords it.

## [0.38.1] - 2026-11-08

- Release in lockstep with pi-roundtable 0.38.1 (a quote in one's own app bubble is readable in every look; a list a model sends as JSON text reaches a tool as the list, so `helper_end` by name works); no package-specific behavior changes.

## [0.38.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.38.0 (display blocks: the web app draws cards, tables, steps, stats, mind maps, Mermaid diagrams, diffs and alerts in a message, and every other surface gets them as text); peer range `>=0.38.0 <0.39.0`, no package-specific behavior changes.

## [0.37.1] - 2026-11-07

- Release in lockstep with pi-roundtable 0.37.1 (an archived temp knight's or a dismissed thread's unread count leaves the tab title and dot without a reload); no package-specific behavior changes.

## [0.37.0] - 2026-11-06

- Release in lockstep with pi-roundtable 0.37.0 (a Presets page with recruits and transfer; the Edit knight sheet as tabs; a searchable skill picker; a lifted row that wiggles and resists its first pixels); peer range `>=0.37.0 <0.38.0`, no package-specific behavior changes.

## [0.36.0] - 2026-11-06

- Release in lockstep with pi-roundtable 0.36.0 (temp-knight presets managed from the knight sheet, shared between knights, and recruited by name); peer range `>=0.36.0 <0.37.0`, no package-specific behavior changes.

## [0.35.0] - 2026-11-06

- Release in lockstep with pi-roundtable 0.35.0 (temp-knight presets; the room drawer shows threads, swipes read and the rooms page swipes modes); peer range `>=0.35.0 <0.36.0`, no package-specific behavior changes.

## [0.34.0] - 2026-11-04

### Changed

- A worker's `bash` follows the core's empty `DEFAULT_SHELL_PASS`: it gets no `GH_TOKEN` unless the host's `shellEnv.pass` names it. The shelf's git and gh calls keep getting `githubToken` as `GH_TOKEN`.

## [0.33.0] - 2026-11-04

### Changed

- The worker process no longer inherits the host's environment: it gets the shell's whitelist (`SHELL_ENV_NAMES`), `PI_CODING_AGENT_DIR`, `TMPDIR`, the variables its model may read, found by the new `modelEnvNames(agentDir)` (each `$VAR` a `models.json` in Pi's agent dir names, and `CLAUDE_*` and `ANTHROPIC_*`), and the names the new option `workerEnv: { pass? }` lists (type `WorkerEnv`). Its `bash` gets only the whitelist and the host's `shellEnv`, never the model's credentials, and its tool results are masked like the host's. **Migration:** a worker on Pi's `auth.json` login, a `models.json` `$VAR` key, or a Claude Code or Anthropic variable needs nothing; a model that reads another variable needs it named, as in `workerEnv: { pass: ["OPENAI_API_KEY"] }`.
- The shelf's git and gh calls (clone, fetch, push, `repo_list` fetch) get the whitelist, git's config, identity and ssh variables, and a GitHub token as `GH_TOKEN` from the new option `githubToken` (a string or a function; type `GithubToken`), by default the host's `GH_TOKEN` read when the plugin sets up, so existing hosts keep working. No other host secret reaches them.

## [0.32.1] - 2026-11-04

- Release in lockstep with pi-roundtable 0.32.1 (optimistic mark-as-read, a Home button at the foot of the room drawer, Discord's -# subtext and line breaks in messages, the shared prompt's description in zh-TW, and the push device list centred); no package-specific behavior changes.

## [0.32.0] - 2026-11-03

- Release in lockstep with pi-roundtable 0.32.0 (plugins hear member joins and manage member roles on Discord); no package-specific behavior changes.

## [0.31.8] - 2026-11-03

- Release in lockstep with pi-roundtable 0.31.8 (the room drawer slides on from where the finger lets it go, without a frame shut); no package-specific behavior changes.

## [0.31.7] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.7 (menu rows hover in the quiet fill with 12 px padding wherever they are used; the message box draws no scrollbar below its tallest; a room row swiped right marks the room read); no package-specific behavior changes.

## [0.31.6] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.6 (channel context reads a peer bot's message up to `peerMessageChars`, default 4000); no package-specific behavior changes.

## [0.31.5] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.5; no package-specific behavior changes.

## [0.31.4] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.4; no package-specific behavior changes.

## [0.31.3] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.3; no package-specific behavior changes.

## [0.31.2] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.2; no package-specific behavior changes.

## [0.31.1] - 2026-11-01

- Release in lockstep with pi-roundtable 0.31.1; no package-specific behavior changes.

## [0.31.0] - 2026-11-01

- Release in lockstep with pi-roundtable 0.31.0; no package-specific behavior changes.

## [0.30.4] - 2026-11-01

- Release in lockstep with pi-roundtable 0.30.4; no package-specific behavior changes.

## [0.30.3] - 2026-11-01

- Release in lockstep with pi-roundtable 0.30.3; no package-specific behavior changes.

## [0.30.2] - 2026-11-01

- Release in lockstep with pi-roundtable 0.30.2; no package-specific behavior changes.

## [0.30.1] - 2026-11-01

- Release in lockstep with pi-roundtable 0.30.1; no package-specific behavior changes.

## [0.30.0] - 2026-11-01

- Release in lockstep with pi-roundtable 0.30.0; the peer range moves to `>=0.30.0 <0.31.0`. No package-specific behavior changes.

## [0.29.2] - 2026-10-31

- Release in lockstep with pi-roundtable 0.29.2; no package-specific behavior changes.

## [0.29.1] - 2026-10-31

- Release in lockstep with pi-roundtable 0.29.1; no package-specific behavior changes.

## [0.29.0] - 2026-10-31

- Release in lockstep with pi-roundtable 0.29.0; no package-specific behavior changes. The core peer range moves to `>=0.29.0 <0.30.0`.

## [0.28.0] - 2026-10-31

### Added

- Workers run in their own git worktrees, so several can work on one repository at once; a finished branch is rebased and fast-forwarded into the clone, and a conflict keeps the branch and worktree and lists its files in the report.
- With the new `modes` and `autonomy` options, workers follow the yolo and long-running modes of the owner conversation that started them, live, and the report lists what yolo approved.

### Changed

- A host-wide `maxWorkers` cap (default 4) with a FIFO queue (`maxQueued`, default 16) replaces the per-repository and per-channel limits; `start()` answers `queuePosition` for a queued task, queued tasks are dropped with a notice on stop, and `presentation.taskQueued` words the queued reply. The core peer range moves to `>=0.28.0 <0.29.0`.

## [0.27.1] - 2026-10-31

- Release in lockstep with pi-roundtable 0.27.1; no package-specific behavior changes. The core peer range stays `>=0.27.0 <0.28.0`.

## [0.27.0] - 2026-10-31

- Release in lockstep with pi-roundtable 0.27.0; no package-specific behavior changes. The core peer range moves to `>=0.27.0 <0.28.0`.

## [0.26.3] - 2026-10-30

- Release in lockstep with pi-roundtable 0.26.3; no package-specific behavior changes. The core peer range stays `>=0.26.0 <0.27.0`.

## [0.26.2] - 2026-10-30

- Release in lockstep with pi-roundtable 0.26.2. The core peer range stays `>=0.26.0 <0.27.0`.

## [0.26.1] - 2026-10-30

- Release in lockstep with pi-roundtable 0.26.1; no package-specific behavior changes. The core peer range stays `>=0.26.0 <0.27.0`.

## [0.26.0] - 2026-10-30

The core peer range is now `>=0.26.0 <0.27.0`.

## [0.25.0] - 2026-10-29

- Release in lockstep with pi-roundtable 0.25.0; no package-specific behavior changes. The core peer range is now `>=0.25.0 <0.26.0`.

## [0.24.2] - 2026-10-29

- Release in lockstep with pi-roundtable 0.24.2; no package-specific behavior changes. The core peer range stays `>=0.24.0 <0.25.0`.

## [0.24.1] - 2026-10-29

- Release in lockstep with pi-roundtable 0.24.1; no package-specific behavior changes. The core peer range stays `>=0.24.0 <0.25.0`.

## [0.24.0] - 2026-10-29

- Release in lockstep with pi-roundtable 0.24.0; no package-specific behavior changes. The core peer range is now `>=0.24.0 <0.25.0`.

## [0.23.2] - 2026-10-29

- Release in lockstep with pi-roundtable 0.23.2; no package-specific behavior changes. The core peer range stays `>=0.23.0 <0.24.0`.

## [0.23.1] - 2026-10-29

- Release in lockstep with pi-roundtable 0.23.1; no package-specific behavior changes. The core peer range stays `>=0.23.0 <0.24.0`.

## [0.23.0] - 2026-10-29

- Release in lockstep with pi-roundtable 0.23.0; no package-specific behavior changes. The core peer range is now `>=0.23.0 <0.24.0`.

## [0.22.5] - 2026-10-25

- Release in lockstep with pi-roundtable 0.22.5. `engines.bun` is now `>=1.4.4` (was `1.4.2`) so no supported setup runs a Bun with the Brotli decoder bug (CVE-2026-111497). The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.4] - 2026-10-25

- Release in lockstep with pi-roundtable 0.22.4; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.3] - 2026-10-23

- Release in lockstep with pi-roundtable 0.22.3; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.2] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.2; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.1] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.1; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.0] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.0. The core peer range moves to `>=0.22.0 <0.23.0`.

## [0.21.0] - 2026-10-20

- Release in lockstep with pi-roundtable 0.21.0. The core peer range moves to `>=0.21.0 <0.22.0`.

## [0.20.0] - 2026-10-18

- Release in lockstep with pi-roundtable 0.20.0. The core peer range moves to `>=0.20.0 <0.21.0`.

## [0.19.2] - 2026-10-18

- Release in lockstep with pi-roundtable 0.19.2. The core peer range stays `>=0.19.0 <0.20.0`.

## [0.19.1] - 2026-10-18

- Release in lockstep with pi-roundtable 0.19.1. The core peer range stays `>=0.19.0 <0.20.0`.

## [0.19.0] - 2026-10-17

- Release in lockstep with pi-roundtable 0.19.0. The core peer range moves to `>=0.19.0 <0.20.0`.

## [0.18.0] - 2026-10-17

- Release in lockstep with pi-roundtable 0.18.0. The core peer range moves to `>=0.18.0 <0.19.0`.

## [0.17.3] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.3; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.2] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.2; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.1] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.1; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.0] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.0; no package-specific behavior changes. The core peer range moves to `>=0.17.0 <0.18.0`.

## [0.16.0] - 2026-10-16

- Release in lockstep with pi-roundtable 0.16.0; no package-specific behavior changes. The core peer range moves to `>=0.16.0 <0.17.0`.

## [0.15.4] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.4; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.3] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.3; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.2] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.2; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.1] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.1; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.0] - 2026-10-14

- Release in lockstep with pi-roundtable 0.15.0; no package-specific behavior changes. The core peer range moves to `>=0.15.0 <0.16.0`.

## [0.14.1] - 2026-10-14

- Release in lockstep with pi-roundtable 0.14.1; no package-specific behavior changes. The core peer range stays `>=0.14.0 <0.15.0`.

## [0.14.0] - 2026-10-14

- Release in lockstep with pi-roundtable 0.14.0; no package-specific behavior changes. The core peer range moves to `>=0.14.0 <0.15.0`.

## [0.13.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.13.0; no package-specific behavior changes. The core peer range moves to `>=0.13.0 <0.14.0`.

## [0.12.1] - 2026-10-13

- Release in lockstep with pi-roundtable 0.12.1; no package-specific behavior changes. The core peer range stays `>=0.12.0 <0.13.0`.

## [0.12.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.12.0; no package-specific behavior changes. The core peer range moves to `>=0.12.0 <0.13.0`.

## [0.11.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.11.0; no package-specific behavior changes. The core peer range moves to `>=0.11.0 <0.12.0`.

## [0.10.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.10.0; no package-specific behavior changes. The core peer range moves to `>=0.10.0 <0.11.0`.

## [0.9.13] - 2026-10-13

- Release in lockstep with pi-roundtable 0.9.13; no package-specific behavior changes.

## [0.9.12] - 2026-10-11

- Release in lockstep with pi-roundtable 0.9.12; no package-specific behavior changes.

## [0.9.11] - 2026-10-11

- Release in lockstep with pi-roundtable 0.9.11; no package-specific behavior changes.

## [0.9.10] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.10; no package-specific behavior changes.

## [0.9.9] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.9; no package-specific behavior changes.

## [0.9.8] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.8; no package-specific behavior changes.

## [0.9.7] - 2026-10-10

### Added

- A held call's approval card is also given to the prompt as `ApprovalDetails`, so a surface that shows structured approvals (web chat) gets the call's whole input; other surfaces show the same text card.
- Requires `pi-roundtable` 0.9.7 or later: the desk imports `approvalDetails` from the kit, which 0.9.6 does not export, so the plugin fails to load against an older core even though the peer range allows it.

## [0.9.6] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.6; no package-specific behavior changes.

## [0.9.5] - 2026-10-10

0.9.4 was tagged but never published (its release checks failed on the recorded prompt texts); everything listed under it is released in 0.9.5.

### Added

- A coding worker posts its progress into its thread as it works, as the host's turns do: longer or structured text as ordinary messages, and short narration with the tools it called in one small-text progress message edited in place. Its approval cards come after the text written before them, the report is posted once at the end, and a failed post or edit is logged without failing the job. `interimText: "off"` (on `coding` and `CodingDeskOptions`) keeps today's thread of task, cards and report; `interimPrimaryChars` sets the length of primary text (default 400). It needs pi-roundtable 0.9.5's `DispatchThread.interim`.
- `CodingWorker.run` takes an optional fourth argument, `CodingProgress` (`messageEnd(message)`, `toolStart(name)`), which `PiCodingWorker` feeds from the worker's session over its IPC channel (message text and tool names only, never thinking).

### Changed

- A worker's approval card no longer expires after 30 minutes: the worker waits for the answer, with no countdown on the card, until it is stopped; the waiting does not count against `timeoutMs`.

### Fixed

- A worker's shell gets the host's scratch dir (`env.scratchDir`): TMPDIR points to it, and writes, redirects and removals inside it run without the owner's approval, as in the agents' shell. Before, every scratch-dir command a worker ran asked the owner.
- A worker whose host has a scratch dir is told it in its system prompt, after the host's own prompt or the default, so a task need not say where temporary files and test homes go.

## [0.9.3] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.3; no package-specific behavior changes.

## [0.9.2] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.2; no package-specific behavior changes.

## [0.9.1] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.1; no package-specific behavior changes.

## [0.9.0] - 2026-10-09

- The extra `skill_list` is offered by whom a conversation serves, not by its kind: only a private conversation whose person holds the owner role (`IDENTITY.tierOf`) gets it. A member's private conversation and any shared conversation, an owner's included, get none, and a failed or absent role lookup offers none. A host that ran its owner's conversation with kind `owner` but without `conversation: { visibility: "private", principalId }`, or without recording it private, loses the list until it does. Needs pi-roundtable 0.9, which gives `SessionContext.conversation`.
- `repo_task` refuses the host's own turns, whose speaker is `SYSTEM_PRINCIPAL`, such as an ops error report's or a Discord webhook report's: their text is untrusted input, and a coding task started there would run later as the owner's. Ask the owner to start it. Needs pi-roundtable 0.9, which exports `SYSTEM_PRINCIPAL`.

## [0.8.0] - 2026-10-07

- Release in lockstep with pi-roundtable 0.8.0; no package-specific behavior changes.

## [0.7.18] - 2026-10-05

- Release in lockstep with pi-roundtable 0.7.18; no package-specific behavior changes.

## [0.7.16] - 2026-10-04

- The worker's shell calls follow pi-roundtable 0.7.16's `shellHoldRule`: an `rm` whose operands all resolve inside the job's workspace, without being it, runs without a hold. Every `git push` stays held.
- A finished job frees its repository before its report is delivered, so the report turn can run `repo_change_report`, `repo_push` or the next `repo_task` there; `idle()` still waits for the delivery.

## [0.7.5] - 2026-10-03

- Add `workerBlockText`, `limits` and `diagnosticChars`; git, gh and worker error text and the report and held-action bounds can be raised or lifted by the host.

## [0.7.4] - 2026-10-03

- Add `toolText` and `presentation.list`, accept a 7–40 character sha prefix in `repo_push`, name git and gh stderr (scrubbed) in failures, carry a worker's own error text into the report, restore the earlier timeout, stop and refusal wording, stop listing declined calls as held, and report the channels the service works for.

## [0.7.3] - 2026-10-03

- Hook caller model/thinking/origin/channel, owner policy, clone adoption, threaded approvals and report formatting through options, and add `pushHoldText` for the held `repo_push` card.

## [0.7.2] - 2026-10-02

First release published by the lockstep workflow; no changes to the package.
The `v0.7.1` tag published nothing.

## [0.7.0] - 2026-10-02

Prepared for the first npm publication.
The earlier `0.1.0` was local-only and was never published on npm.

### Changed

- Move into the pi-roundtable workspace with preserved Git history and lockstep version `0.7.0`.
  CI checks the core and all packages; the shared `publish.yml` releases them from one `v*` tag.

### Added

- Add a managed repository shelf with clone, list, change-report and exact-commit push tools.
- Add background out-of-process Pi coding workers with host-side owner cards and a work timeout that excludes approval waits.
- Hold every repository push by default, with an explicit owner-repository allowlist.
- Add configurable Git host cloning, model, Pi extension packages, skill selection and result delivery.
- Document the host security boundary and provide offline integration tests and release workflows.
