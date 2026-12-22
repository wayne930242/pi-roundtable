---
type: Changed
packages: [core, web]
---
In the steady shell a task opens as its conversation, drawn as the coordinator's: the newest messages in view, older ones read in as you scroll up, and the box to go on under them. The head names the way back, the knight and how the task stands, and offers the one step that fits now; everything else is in the menu beside it. The description, handoff, progress, history and conversations are in an overview tab next to the campaigns and the completed to-dos.

What waits for you stands at the end of the conversation: an approval, a question, a standing request to decide, or a turn that ended with an error, with its reason and a way to try again. Such a turn reads "Stopped by an error" in the task list, the head and the status card alike, and no longer claims that the knight asked something.

When a turn fails after its message was saved, the card of the failure is all that says so: the message stands in the conversation and is gone from the box, for a first message, a reopened task, a campaign and "Try again" alike. When it is not certain that the message was saved, it is back in the box, with one note to look at the conversation before sending again. The same holds when the answer was lost while a knight worked, as on a phone that sleeps or behind a proxy that ends long requests: a message that arrived leaves the box as soon as the conversation shows it.

A new task is a short sheet: what is to be done, who takes it, and whether to keep it for later or start. What was typed is kept when the sheet closes, and if it could not be saved the sheet says so beside it.

`GET tasks/:id/conversations/:conversationId/history` takes `latest=1` and `before=` to read back from the newest message and answers with `earlier`, and a status card has `failure: "timeout"` when its turn ended at the time limit. While a host of an older version writes to the same database, a turn that it ends with another error can still be shown as ended at the time limit.

`POST tasks` takes a `requestId`: sent again after a lost answer it returns the task it made, so pressing Start twice makes no second one. The first message to a knight and a handoff send one too. If that task was made of other words, or something has happened to it since, it is left as it is: the page says that it was already made and keeps what was typed, and sending again makes another task. Status cards and a note's tasks have `standingPending`, `standingDecision` and, for a standing task, `nextRun` with the time zone it is told in, `nextRunZone`, so a task reads the same in the task list, on its page, on its card and on a note.

A sheet left open on a page of the steady shell closes when that page goes out of view, where it kept the next page from taking any press. One that holds what you typed or chose, such as a branch task, a prompt or a skill, is there again with it when you come back, and so is a URL that is shown only once. What you typed in "Edit task", "Update progress" or "Assign knight" is in the form when you open it again, until you save it or close the form.

What a task's write that went wrong says waits on the page it belongs to, whatever you do elsewhere meanwhile, and is gone once you have seen it and go elsewhere. A write that a reconnect cut off is told there too. A branch whose quoted message is deleted keeps what you typed, says that the passage is gone, and can be saved without it. A branch or a handoff that is saved after you left its page is done with, and takes you nowhere.
