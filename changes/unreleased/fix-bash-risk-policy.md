---
type: Fixed
packages: [core, coding]
---
Add `shell.query` to `autonomy.yolo.allow` to let yolo approve queries such as `sudo --version` and `git config --list --name-only` without approving privileged commands or credential reads.
With that setting, deleting a GitHub repository, removing Docker volumes, or clearing the workspace requires confirmation by default (`shell.major-delete`), even when yolo may approve routine cleanup.
The host, runner and coding worker use the same setting.
Callers that use `holdChain` directly can set `HoldContext.bashEffects` to `true` to get the same classifications.
