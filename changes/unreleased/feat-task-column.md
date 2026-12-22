---
type: Changed
packages: [core, web]
---
The tasks of a task workspace stand in five sections: what needs you, what is in progress, what is set aside, standing tasks with the conversations that have a schedule, and the recent conversations of the last 30 days. Each row is in one section only, says on one line which knight has it and how it stands, and shows what is unread. Reading a conversation there marks it as read. The rows appear once all of them are known, and stay in their places while the page reconnects.

Past and archived work is a list of its own behind one row, newest first, and reads on as you scroll. Search covers both and says which results are past.

`TaskSummary` has `standingDecision` when a standing request is drafted and waits for the owner's decision, and `GET tasks/sources` takes `current=1` for only the segment each open room continues.

In the task workspace a task that has not started names its knight as "Knight", not "Rule".
