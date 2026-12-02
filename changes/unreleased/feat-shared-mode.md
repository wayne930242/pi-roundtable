---
type: Added
packages: [core]
---
`preset: "shared"` sets up a host many people talk to in one key: it requires `runner` (the host stops at start with a `ConfigError` naming `runner` without it), so every conversation but the owner's own runs `bash`, `read`, `edit` and `write` in the runner and a persona's selection may name them on a chat-only host; it sets `imageTool: "selected"` and gives `generate_image`, `poll_create` and `poll_end` the `member` tier. A setting the configuration writes itself wins over the preset, a selection still has to name each tool, and without `preset` nothing changes. `ResolvedConfig.preset` lists what the preset filled in, and `roundtable doctor` prints it on a new `preset` line.

`pollResultTurns` in `pi-roundtable/kit` gives a plugin's own claim `background` and `backgroundRefusal` for `POLL_TARGET` alone (`PollResultTurns`), so it hears the results of the polls its turns started: each runs as the poll's starter with the `PollResultAnswer` (kind, selection, optional origin) the claim gives for the channel, never as a message, and it skips other targets, turns not run as the starter, and conversations that are gone or now someone else's. `PollResultTurnsOptions` takes the turns, the conversation registry and that `answer`.
