---
type: Fixed
packages: [core, web]
---
If you stop a task message before it reaches the conversation history, the web app keeps your text as an editable draft in that conversation.
It does not mark the draft as failed or resend it automatically.
Messages already in the history stay there without a second copy in the composer.
Plugins can check for `unsaved: true` on a stopped `TaskConversation.run` result to tell when the ledger never recorded the message.
