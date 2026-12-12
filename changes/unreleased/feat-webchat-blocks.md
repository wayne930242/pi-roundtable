---
type: Added
packages: [core, webchat]
---
`webChat` accepts a `blocks` list of pi-better-show kinds to keep in replies, conversation history and new notices.
The default formatting guidance tells the model which kinds the client draws.
The built-in runtime accepts `{ fullReplies: true }` in `recentTranscript` so a long reply keeps its closing fence.
