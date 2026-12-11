---
type: Fixed
packages: [web]
---
The knights' `webhook_create`, `webhook_list` and `webhook_revoke` tools reach their turns: `webConsole` put them on the plugin object, where the host never read them, so no agent had them since they were added in 0.39.0. Setup now contributes them while the `rooms` pane is on.
