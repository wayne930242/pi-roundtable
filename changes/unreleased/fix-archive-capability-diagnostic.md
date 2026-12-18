---
type: Fixed
packages: [web]
---
The web console now logs one warning at startup if `archivedHistoryOwnerId` is set but the agent server lacks `AGENTS.archiveSources`.
The console still starts, and requests for archived history still return 404.
