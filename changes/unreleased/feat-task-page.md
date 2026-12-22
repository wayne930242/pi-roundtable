---
type: Changed
packages: [core, web]
---
In the steady shell a task opens as its conversation, drawn as the coordinator's: the newest messages in view, older ones read in as you scroll up, and the box to go on under them. The head names the way back, the knight and how the task stands, and offers the one step that fits now; everything else is in the menu beside it. The description, handoff, progress, history and conversations are in an overview tab next to the campaigns and the completed to-dos.

What waits for you stands at the end of the conversation: an approval, a question, a standing request to decide, or a turn that ended with an error, with its reason and a way to try again. Such a turn reads "Stopped by an error" in the task list, the head and the status card alike, and no longer claims that the knight asked something.

A new task is a short sheet: what is to be done, who takes it, and whether to keep it for later or start. What was typed is kept when the sheet closes.

`GET tasks/:id/conversations/:conversationId/history` takes `latest=1` and `before=` to read back from the newest message and answers with `earlier`, and a status card has `failure: "timeout"` when its turn ended at the time limit.
