---
type: Fixed
packages: [core, web]
---
An agent has `schedule_create`, `schedule_list`, `schedule_update`, `schedule_cancel` and `delegate_task` in its task conversations, as in its own room; before, the host logged `selected tools missing` and ran the turn without them. A due schedule and a delegated report start a new turn in that same task conversation, for the owner who set them up, after any running turn of the task. The turn is shown as a handoff, never as something the owner wrote, and it approves nothing.

A task's schedule runs only while the task is open, its assignment and agent are unchanged, its conversation is started and not closed, and its creator is still an owner; otherwise the run is skipped, `last_status` says why, and its precheck does not run. A recurring schedule runs again once a completed task is reopened under the same assignment. In a turn that a task's Webhook post started, the agent can list schedules but not create, change or cancel them, nor delegate.

Cancelling, pausing or changing a recurring schedule now also stops a run of it that is still waiting, in every room as in a task conversation; before, a due run waited behind a running turn and then ran anyway. `last_status` says that the schedule was paused or changed while the run waited. A run that already started is not stopped.

The schedules pane names a task's schedule by the task's title and its agent and links its conversation, and the task's page shows the task's schedules with the next run, on a phone as a row of its task menu. The schedule of a finished or reassigned task stays listed there, so you can cancel it. An approval card that saves a precheck script for a task names the task and its agent, and Discord's schedule list says `a task conversation`; neither shows the channel key.

A task conversation shows a due schedule by its title and task, and a delegated report by its title, with the full text the agent received one tap away.

For plugins: `taskConversationOf` returns the conversation ID of a task conversation's channel. `ChannelClaim.backgroundRefusal` may return a promise, and a claim that queues its own background turns sets `queuesBackground: true`.
