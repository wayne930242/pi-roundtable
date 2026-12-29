# Changelog

All notable changes to this project will be documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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

- Release in lockstep with pi-roundtable 0.62.0 (one task board, approvals in place, Better Show 0.11.0); no package-specific behavior changes.

## [0.61.0] - 2026-12-16

- Release in lockstep with pi-roundtable 0.61.0 (Task conversations, resumable history and live status cards); no package-specific behavior changes.

## [0.60.0] - 2026-12-15

- Release in lockstep with pi-roundtable 0.60.0 (Agent inbox for handoffs and sandbox reports); no package-specific behavior changes.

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

### Added

- `runner` runs `bash`, `read`, `edit` and `write` in the runner container for every conversation except the owners' own: the owner's direct messages, and an agent's conversation only the owners reach (`AgentSessions.ownersOnly`: its room on a surface that declares its agent rooms the owners' alone, `ChatSurface.agentRoomsOwnersOnly`, which pi-roundtable-web does, and a temp knight's room there made in its parent's room). A room on a surface that does not declare it runs in the runner. That covers agents' Discord channels and threads and groups' rooms and seats on a full-tools host, and personas whose selection names those tools on a chat-only host. Without `runner` nothing changes. Set `{ driver: "docker", image }` and the host starts the container itself with no network. Set `{ driver: "socket", socket }` to reach a sidecar. Optional settings cover the time and output limits, how many idle days a workspace is kept (`keepDays`), and the tier those tools need there (`minTier`, default `member`). In those sessions the tools work in the conversation's workspace in the runner. A temp knight works in the workspace of the parent turn that made it, as it shares the workspace on the host, until that origin is gone (`AgentSessions.runnerHome`); from its next turn it then works in its own. A bash output too long to show is kept whole in the workspace's `.tmp`, and Pi's `grep`, `find`, `ls` and `powershell`, which would reach the host, are not there: a selection that names one is refused. `attach_file`, `generate_image`, the Discord tools' file paths and pi-roundtable-drawing's saved pictures reach that workspace through `ToolTurn.workspace.files` (`WorkspaceFiles`, `WorkspaceFile`), never through the host's disk. The core's `runner-shell` rule holds what the shell rule holds. When the speaker is below the owner, only that speaker can answer the card. An owner's card works like a host shell hold, and yolo mode judges `runner-shell.<class>` as `shell.<class>`. Idle workspaces are removed at start and once a day, and a conversation that retention deletes takes its workspace with it. Plugins read the setting as `context.env.runner` (`RunnerSettings`; the configuration's form is `RunnerConfig`, with `RunnerDriverConfig`). `roundtable doctor` reports whether the runner is reachable. pi-roundtable-webchat lets a persona's selection name the four tools on a chat-only host when `runner` is set.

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

- `toolText` no longer accepts a name `Object.prototype` has (`toString`, `constructor`) as a tool, a misspelled `draw_cards` argument stops the start even when the host has no decks, and `DEFAULT_DRAWING_TOOL_TEXT` is frozen at every depth, so writing into it throws instead of changing the wording of every later `drawing()` in the process; a spread of it still composes.

## [0.45.2] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.2 (chat home: one accent badge for every agent picture, pins drag again); no package-specific behavior changes.

## [0.45.1] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.1 (chat home: Home leads the list, group figures under the bar); no package-specific behavior changes.

## [0.45.0] - 2026-11-10

- Release in lockstep with pi-roundtable 0.45.0 (Places reads, chat-first home, other-comments note); no package-specific behavior changes.

## [0.44.1] - 2026-11-09

- Release in lockstep with pi-roundtable 0.44.1 (SVG attachments shown inline, sandboxed); no package-specific behavior changes.

## [0.44.0] - 2026-11-09

- Release in lockstep with pi-roundtable 0.44.0 (agent places storage, every oversized file split, worker worktree race fixed); no package-specific behavior changes.

## [0.43.0] - 2026-11-09

### Added

- `pi-roundtable-coding` exports `DEFAULT_TOOL_TEXT`, the shipped description and argument text of every repository tool, so a host sets `toolText` for only the wording that differs and sees what an upgrade changed. The `presentation` hooks `list`, `changeReport`, `taskStarted` and `taskQueued` now receive the package's own text as a last argument, so a host can append to it instead of replacing it.
- `pi-roundtable-drawing` takes a `toolText` option, the same for its five tools, and exports `DEFAULT_DRAWING_TOOL_TEXT`; unset text keeps the package wording, and a tool or argument the plugin does not have stops the start.

## [0.42.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.42.0 (interactive display blocks answered in the app, hold rules yolo mode never approves, and MCP tool hints); no package-specific behavior changes.

## [0.41.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.41.0 (an agent team that lives in the app on a Discord host without an agent guild); no package-specific behavior changes.

## [0.40.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.40.0 (interactive blocks answered in the app, and chats that cannot show them say so); no package-specific behavior changes.

## [0.39.1] - 2026-11-08

- Release in lockstep with pi-roundtable 0.39.1 (the coding plugin reads its stored worker limit at start, so `Roundtable.check()` passes with `settingsInDatabase`); no package-specific behavior changes.

## [0.39.0] - 2026-11-08

- Release in lockstep with pi-roundtable 0.39.0 (incoming webhooks for the knights' app rooms; agent tools place rooms in the app's room groups; the owner sets the coding worker limit in Settings); no package-specific behavior changes.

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

- Release in lockstep with pi-roundtable 0.34.0 (an agent's shell gets no host secret by default, GH_TOKEN included); peer range `>=0.34.0 <0.35.0`, no package-specific behavior changes.

## [0.33.0] - 2026-11-04

- Release in lockstep with pi-roundtable 0.33.0 (the agents' shell gets a whitelisted environment, secret reads and docker run/exec are held even in yolo, and tool output masks secrets); peer range `>=0.33.0 <0.34.0`, no package-specific behavior changes.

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

- Release in lockstep with pi-roundtable 0.28.0; no package-specific behavior changes. The core peer range moves to `>=0.28.0 <0.29.0`.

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

- Release in lockstep with pi-roundtable 0.22.5. `engines.bun` is now `>=1.4.4` (was `1.3.0`) so no supported setup runs a Bun with the Brotli decoder bug (CVE-2026-111497). The core peer range stays `>=0.22.0 <0.23.0`.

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

- Release in lockstep with pi-roundtable 0.9.7; no package-specific behavior changes.

## [0.9.6] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.6; no package-specific behavior changes.

## [0.9.5] - 2026-10-10

0.9.4 was tagged but never published (its release checks failed on the recorded prompt texts); everything listed under it is released in 0.9.5.

### Added

- Every image tool also saves its picture as `<scratchDir>/drawings/<tool>-<timestamp>.png`, or under the workspace without a scratch dir, and names the path in its result, so the model can send it on with `attach_file` or a `discord_send_message` file `path`. It still attaches the picture to the reply, and a session with neither root (with pi-roundtable before 0.9.5, any session) only attaches it.

## [0.9.3] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.3; no package-specific behavior changes.

## [0.9.2] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.2; no package-specific behavior changes.

## [0.9.1] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.1; no package-specific behavior changes.

## [0.9.0] - 2026-10-09

## [0.8.0] - 2026-10-07

- Release in lockstep with pi-roundtable 0.8.0; no package-specific behavior changes.

## [0.7.18] - 2026-10-05

- Release in lockstep with pi-roundtable 0.7.18; no package-specific behavior changes.

## [0.7.6] - 2026-10-03

### Changed

- `permissive` also accepts an empty node id, a sigil intention with no letters or only blanks, and an unknown sacred-geometry color.

## [0.7.5] - 2026-10-03

### Added

- `permissive` accepts what a looser host sends; `mapLimits` values must be whole numbers of at least 1.

## [0.7.4] - 2026-10-03

- Add `cardPresentation.result` for the card draw result text and `mapLimits` for longer relationship-map text.

## [0.7.3] - 2026-10-03

- Add `DrawingOptions.cardPresentation` for trusted operator card headings and reversal suffixes.

## [0.7.2] - 2026-10-02

First release published by the lockstep workflow; no changes to the package.
The `v0.7.1` tag published nothing.

## [0.7.0] - 2026-10-02

Prepared for the first npm publication.
The earlier `0.1.0` was local-only and was never published on npm.

### Changed

- Move into the pi-roundtable workspace with preserved Git history and lockstep version `0.7.0`.
  The shared `publish.yml` releases the core and all packages from one `v*` tag.
- The tools attach each picture to the agent's own reply with `turn.attachFile` instead of posting it as a separate message from the bot, so on Discord the picture arrives under the agent's name and avatar, after its text.
  This needs pi-roundtable 0.7.0 or newer; the peer dependency is now `>=0.7.0 <0.8.0`.
- A picture over the 10 MiB file limit of `REPLY_FILE_LIMITS` is refused with advice to ask for a smaller one.
  A turn that already holds the most files, or a surface that cannot carry files, fails the call with the host's message instead of dropping the picture.
- The tool results now say the picture is attached to the reply, not posted to the channel.
- Ship `@types/d3-force` as a dependency, since consuming hosts compile the published TypeScript source and need its declarations.

### Added

- `drawing(options)`: a pi-roundtable plugin whose tools draw images locally with node-canvas and post them to the channel of the turn as files.
- `relationship_map`: hand-drawn relationship maps, Rough.js on canvas laid out with d3-force.
- `magic_circle_generate`, `sigil_generate` and `sacred_geometry_generate`: magic circles, sigils, and sacred geometry. The Sri Yantra is a simplified figure, not the canonical nine-triangle construction.
- `draw_cards`: card draws and spreads from the operator's own decks, read from `deckDir` (one subdirectory with a `deck.json` for each deck). The package ships no card faces.
- The options `deckDir`, `random` (a seedable random source) and `minTier`.
- Noto Sans TC Bold under the SIL Open Font License, with its license, for the labels.
