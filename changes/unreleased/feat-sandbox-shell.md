---
type: Added
packages: [sandbox]
---
`PiSandboxRuntime` takes `shell: true`, which gives the Pi worker its built-in bash, read, edit and write tools in the channel's container, with `/workspace` as their working directory. User-level installs from pip, uv, npm and bun land in the workspace and survive container restarts, their bin directories come first on `PATH`, `SANDBOX_OUTBOX` names each turn's outbox so a file written there is attached to the reply, and the model's prompt says how to handle office files (xlsx, docx, pptx, csv, pdf) with python or node. The root filesystem stays read-only, the worker stays non-root, and no credential enters the container. A shell requires `memory.visibility: "shared"`, and the broker fails a turn rather than send a private prompt, private history or a `privateTo` tool result into a shell channel, since every guest there can read the workspace. The worker reports the shell in its ready handshake, and a host with `shell` refuses an image that does not.

`PiSandboxRuntime` takes `network: "<docker network>"`, which attaches Pi containers to that network instead of none; `host` and `container:<name>` are refused. The host must filter private ranges on that network itself. A container whose shell or network differs from the runtime's options is recreated on its next start. Precheck scripts and the research worker stay sealed.
