# Changelog

## [Unreleased]

## [0.69.0] - 2026-12-30

- Release in lockstep with pi-roundtable 0.69.0 (task card menus, checked new tasks, permanent delete and reply cards); no package-specific behavior changes.

## [0.68.2] - 2026-12-28

- Release in lockstep with pi-roundtable 0.68.2 (the phone's bottom bar and the conversation's end around the on-screen keyboard); no package-specific behavior changes.

## [0.68.1] - 2026-12-27

- Release in lockstep with pi-roundtable 0.68.1 (vault card place and test folders); no package-specific behavior changes.

## [0.68.0] - 2026-12-27

### Added

- `pi-roundtable/kit`, the browser and the sandbox now share `isPublicAddress`, which checks whether an IP address is public. The shell holds reads of `*.vault-key` files for approval by default.

## [0.67.1] - 2026-12-27

- Release in lockstep with pi-roundtable 0.67.1 (guest entry over https and clearer Space cards); no package-specific behavior changes.

## [0.67.0] - 2026-12-26

- Release in lockstep with pi-roundtable 0.67.0 (knights ask the Space Builder, daily totals in Spaces); no package-specific behavior changes.

## [0.66.1] - 2026-12-26

- Release in lockstep with pi-roundtable 0.66.1 (Spaces, tagged as 0.66.0 and never published); no package-specific behavior changes.

## [0.66.0] - 2026-12-26

### Added

- `sealedBrowser()` runs a script of the host's own in the browser image without any network: no agent, no model, no proxy. A run takes at most 90 seconds and its container is removed however it ends. At most two runs go at once, one per `SealedJob.owner`; jobs without an owner share one line, and `onQueue` tells when a job waits. A `SealedBrowserError` tells a failure of the script or its limits from one of Docker or the image.

### Security

- The web page's server answers a request for a frame (`sec-fetch-dest: iframe`, `frame`, `embed` or `object`) with 404, except on the routes that are meant for one, such as a PDF of the files pane. An answer that brings `referrer-policy: no-referrer` keeps it; any other value is overwritten as before.
- `sealedBrowser()` of `pi-roundtable-browser` names every proxy variable as empty, so that its container gets none from the machine's own Docker settings.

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

- Release in lockstep with pi-roundtable 0.46.0; no package-specific behavior changes.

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

- Release in lockstep with pi-roundtable 0.43.0; no package-specific behavior changes.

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

- Release in lockstep with pi-roundtable 0.22.5. `engines.bun` is now `>=1.4.4` (was `1.4.2`) so no supported setup runs a Bun with the Brotli decoder bug (CVE-2026-111497). The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.4] - 2026-10-25

- Release in lockstep with pi-roundtable 0.22.4; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.
- The worker image builds on `node:24.22.1-bookworm-slim` (was the floating `node:24-bookworm-slim`), the first Node 24 with the Brotli decoder fix (CVE-2026-111497). Rebuild the image.

## [0.22.3] - 2026-10-23

- Release in lockstep with pi-roundtable 0.22.3; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.2] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.2; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.1] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.1; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.0] - 2026-10-21

- First release, in lockstep with pi-roundtable 0.22: `browserAgent(options)` and its `browser_task` tool, the `BrowserDriver` port (`start(context)` returns the worker's tools, skills and a `dispose`), and the default `agentBrowserDriver(options)`: agent-browser and Chromium in a Docker container with no network, a host-side egress proxy that refuses every non-public destination, one `agent_browser` tool with a command policy, and the agent-browser guide of the image's own version loaded into the worker. Requires pi-roundtable `>=0.22.0 <0.23.0`, whose `WORKER_SESSIONS` service it uses.
