# Changelog

All notable changes to this project will be documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.69.0] - 2026-12-30

### Added

- Every row of the task column opens a menu of what can be done with it on a long press, a right click, the Menu key or a ⋯ button: a knight's schedules can be managed, paused, resumed and ended, a conversation archived, and a task edited, reassigned, completed, archived or reopened without opening it.
- On a host that can delete, an archived task and an ended conversation can be deleted for good from the past, after a question that names it.
- Owners can delete an archived task or an ended conversation for good, through `DELETE api/tasks/:id` and `DELETE api/tasks/sources/:room`. The task's or conversation's messages, files, cards and model transcripts go with it, and nothing brings them back. `GET api/tasks` answers `purge: true` where the host can do this. Both answer `409` while something of it still runs or waits. The web README lists what a deletion does not reach, such as database backups.
- An `AgentRuntime` can add `discardEnded` to remove one ended conversation. On a host whose runtime has no such method, `purge` is absent and both routes answer `404`.
- `taskLedger({ reviewNewTasks: true })` has the coordinator look over each task an owner makes before any knight starts. It checks for duplicates and drafts the handoff; the owner edits and confirms it, then runs it now or keeps it for later. **New task** can also ask for a task that repeats. Off by default.

### Changed

- A message's menu says "Reply" instead of "Quote reply". It puts a card over the message box with the author and the first lines of the message, and leaves what was typed as it is. The sent message shows the card over its words; pressing it goes to the original, also when that is further back.
- The app's `send` frame takes `replyTo`, the id of a message in the room, and a stored message carries `replyTo` with the author and the start of the text of the message replied to, or `gone`. The agent's turn quotes at most 4,000 characters of it, marked line by line and named as the words of a person, an agent or an untrusted outside source. In a group, the member replied to answers.

### Fixed

- A standing request now wakes the coordinator by itself. It used to wait at "Waiting for the coordinator's check and draft." until the coordinator happened to list the requests. If the check fails, the request says why and offers **Try again**. This applies to every host with `campaigns: true`, and to requests that already waited.

## [0.68.2] - 2026-12-28

### Fixed

- On Android, the bottom bar of the task workspace comes back when the on-screen keyboard is put away with the back gesture, which leaves the message box focused.
- A conversation read at its end stays at its end when the on-screen keyboard rises, when the message box grows, and after a finger pulled at the end without moving it.
- The task workspace's More page no longer lists "Groups" and "Folders and order". Existing groups and folders are kept, a group is still edited from its own conversation, and the page at `/more/groups` is gone.

## [0.68.1] - 2026-12-27

### Fixed

- A use of a vault note that has ended stands in the conversation where it was asked for, above the answer it went into, instead of staying below every later message.

## [0.68.0] - 2026-12-27

### Added

- Tools can check `ToolTurn.byMessage` for the owner's own words and use `ToolTurn.waitForOwner` to pause the turn's clock while waiting for a reply. The web app uses `ownQuestion` to distinguish answers to the owner's own work from answers to scheduled or unsolicited questions, even after the original turn ends.
- `TaskLedger.ownWork` lets a tool verify the owner's current assignment again under lock. The web app excludes tasks started by Space buttons, and a background report delivered to a task now carries its author's name when no other cause was given.
- `pi-roundtable/kit`, the browser and the sandbox now share `isPublicAddress`, which checks whether an IP address is public. The shell holds reads of `*.vault-key` files for approval by default.
- Owners can keep encrypted notes in the notebook with `WebConsoleOptions.vault.keyFile`. Only the owner's open request returns the content. `ConfigView` tells the owner whether the host could read its key file. Knights see only the title, destination and format checks. With the owner's consent, `notebook_use` sends a request to the service named on the note. The owner can allow one request or up to twenty reads in the same turn, and stop further reads at any time. The store now supplies `Agent.createdAt` so a new knight with the same name cannot use the old knight's consent.
- Owners can save a Vault note in the notebook, check its use history and revoke it. The main conversation asks before a knight can use it, with a choice to allow one read or further reads during the same work. Writes always need separate approval.

## [0.67.1] - 2026-12-27

### Fixed

- Owners can discard a knight’s unfinished Space draft once the Builder has stopped working on it. When the owner who asked is the only reader, room cards distinguish a stop, a question and a drawing awaiting review through an optional `outcome` on `HelperRun` reports and `IntercomCard`. The host supplies links and approval status, and the knight’s report quotes what a new or changed button action would send and to whom.
- The guest entry redirects HTTP visits to HTTPS before sign-in when the proxy sets `X-Forwarded-Proto: http`. Guests who signed in with the wrong account can read its address even when Cloudflare hides email addresses by default.

## [0.67.0] - 2026-12-26

### Added

- With Spaces and helpers on, your knights can use the built-in helper `space-builder` to make or change a Space, from a room or a task. Only an owner's own turn can ask; a turn that somebody else handed over cannot, nor can a schedule, a delegated task or a poll it started. If the Builder asks a question, the knight can answer it in the same draft.
- The conversation shows one card per job. The card tells what was asked only where the owner who asked is the sole reader when it is posted; elsewhere it tells the state alone. It never carries the report.
- Space charts can now show one value per day even when you make several entries that day. Choose the sum, average, count, last value, minimum or maximum. Numbers can show today’s result, and custom parts and `space_read` can read the daily series.
- An empty chart of a source now says whether the source has no numbers yet, is still being asked or could not be reached. Notices about older days no longer start with two punctuation marks in a row.
- A knight's request to the Space Builder has a draft of its own and leaves your conversation with the Builder alone. A change that another reader of the Space could notice, and a button that would speak in your name, wait for you to agree; other changes go live by themselves. Knights have their own limit of 10 requests an hour, apart from yours.
- Rollback note: with 0.66.1, knights' drafts appear without attribution in your conversation about a new Space and move into the next Space you create there.
- When a knight asks for a new Space, its draft stands on the shelf until the Space is made. Open it there or from the knight's link to answer a question, review the drawing or stop the work. A Space and its versions say which knight had them made, and the presets page lists the built-in helpers above your presets.

## [0.66.1] - 2026-12-26

### Fixed

- 0.66.0 was tagged but never published: its release run stopped on a test of the browser check for custom parts before any package was published. 0.66.1 carries 0.66.0's changes.
- The browser check of a custom part starts counting how long the page has stood still when the part opens. It could press while the part was still moving, and then refuse a part whose button works.

## [0.66.0] - 2026-12-26

### Added

- Spaces, behind the new option `spaces`: each owner keeps small tools made of parts, such as a log of readings with a chart, on a shelf in the task workspace. It needs `appearance.openCoordinator` with `taskLedger()`, and legacy navigation off. Pages hold text, numbers, charts, tables, forms, lists, buttons and schedules, and can be laid out in grids, tabs, folds or dialogs; what is typed or chosen in a page's filters is neither sent nor kept. An owner adds, changes, removes and restores records, and typed words stay on the device until they are saved. A button starts a task with a knight and follows it in place (if the knight never came, it can be started again after two minutes), or sends its words to the coordinator as the owner's own message. A schedule of the owner's own can be paused, resumed and run once now. Limits: 30 unarchived Spaces per owner; per Space, 8 pages, 3 custom parts and 20,000 records.
- A built-in helper, the Builder, makes and changes Spaces: an owner says one sentence, sees a drawing of the page that changes most with an account of what else would change, and agrees. The version is live at once, earlier ones can be used again, and records stay. The model, `spaces.builder.model` or else the coordinator's, reads the Space's definition, the last lines said to the Builder, and the names of sources, active agents and the owner's schedules, but no record, number, note, conversation or other person's name. A build takes at most 18 model calls and ten minutes of work, or 30 minutes including the wait for checks.
- `spaces.checker` takes a sealed browser, such as `sealedBrowser()` of `pi-roundtable-browser`; only with one are custom parts added or changed. A custom part is a small program in a sealed frame, fed with the answers it names. It adds an entry by one press, confirmed by a notice with Undo, and changes one only after the owner agrees in the page's dialog. It runs only in a browser that proves it holds the frame (Chromium 152 or later, never on an iPhone); elsewhere the page says to open it in Chrome on a computer. The Builder says beforehand what it reads and records, writes its code after the owner agrees, from its purpose, the names of what it reads and invented records, and tries it in the sealed browser with up to three repairs; it goes live only if it passes. A change to the data it reads or writes needs another check. Pages of ready parts are tried too, but a timeout alone does not stop them. A checker of your own gets an `owner` and `onQueue`; without its calls, waiting counts as work.
- `spaces.sources` lists daily numbers a Space may show, each `{ id, name, series, read }`. `read` is called only for the owner, with their id, series ids, a range of days and a `signal`, when they open a Space whose copy is over an hour old or press "Fetch again". Set a source's `days` (3 to 366) to limit one call: the newest three days come first and older ones in batches, and the page says which are missing. A call has 20 seconds; a failure keeps the last good copy. A day or series left out has no number, so throw when a series cannot be read. Heed `signal`: the source is not asked again until the call settles, for two minutes at most.
- With `spaces` on, knights have the tools `space_list`, `space_read` and `space_add`. In a turn for an owner, every knight reads all of that owner's Spaces and can add entries under its own name, at most 20 in a turn; none changes or removes one. What the tools take and answer is hidden from other people's turns. Rename any tool of your own with one of these names, or the host does not start.
- With `admission: "access"`, an owner can share a Space with people who sign in to the same app and are not owners. A reader sees every page, uses the controls that open content, and adds entries where a form or custom part offers it, at most 200 a day in that Space, removed ones included. Readers see a schedule's title, next run and last status, not the knight's name or the result. Only the owner changes entries, asks a knight, starts a task, fetches a source, manages schedules, uses the Builder, sees earlier versions or shares. What a reader is sent covers each value their controls can set, taken separately, so it can include a part that no order of presses opens; a filter only the owner can set gives readers neither its condition nor its field.
- `spaces.guests` lets an owner invite a Google account that has no console account; it needs its own hostname, listener and Google client (see the README). The app sends no mail: the owner copies the message. A guest has 14 days to sign in with a verified Gmail or Google Workspace address, then reads the shared pages and adds entries where a form offers it. A team can have 20 guests, unused and expired invitations included until ended. Stopping a share removes one Space; ending the invitation removes them all and signs the guest out everywhere.
- Before the owner builds a change, restores a version or undoes a build, the page says who would see more records, calculations or schedules, including guests by name and email, and asks again if that has grown. Stopping a share takes effect on the next request, and an owner who is disabled or loses the role shares nothing until restored. Archiving a Space ends its sharing and pauses the schedules only it shows. The undo beside the notice brings both back, except what changed since; restoring it later from the archive brings back neither.
- Rollback note for `spaces`: unsaved words stay in the browser under keys that begin with `rt-space:`. An older version does not know them, so a logout after a rollback leaves them on the device until this version runs again and someone signs in with another login. Before a rollback, ask people on shared devices to save or discard what they typed and to log out.

### Fixed

- In the Vellum look a switch is a pill again, and not a circle; what can be pressed stays as large as a finger.
- Undoing a knight's change of a note no longer puts a line back beside your own later version of it where the knight had put another line in its place, nor into another section where you had moved the line above it and written on it. The card says that the note was changed since and offers the line instead.
- Where an undo of several changes is not possible, the card also offers what you had written between two of them and the knight then took out.
- On a wide screen the menu of the main conversation opens under its button at the top right, no longer in the bottom left corner of the window.
- The conversation's place in the bar of the task workspace leads back to the entry that was open last; it led to an address the page does not know when that was not the coordinator.
- The clock beside the schedules of a conversation stands level with its text, and the line has the page's own arrow instead of the browser's triangle.

### Security

- The web page's server answers a request for a frame (`sec-fetch-dest: iframe`, `frame`, `embed` or `object`) with 404, except on the routes that are meant for one, such as a PDF of the files pane. An answer that brings `referrer-policy: no-referrer` keeps it; any other value is overwritten as before.
- `sealedBrowser()` of `pi-roundtable-browser` names every proxy variable as empty, so that its container gets none from the machine's own Docker settings.

## [0.65.0] - 2026-12-24

### Added

- For plugins: a tool defined with `private: true` keeps each call to one person. The arguments and whatever the call ended with (a result, a refusal, an error, a stop) are hidden from other people's turns, the summary of a long conversation, the live progress line and stored transcripts, also after the plugin is removed. What the agent writes in its reply is not hidden. Tools that do not set it work as before.
- For plugins: the call of a private tool belongs to the person speaking, or to the one its `run` names with `turn.keepPrivate(principalId)`. The host's own turns, such as the one a Webhook post starts, read such a result only when the tool passes `{ host: true }`, or `{ host: "sole-owner" }` to end that once the host has a second owner. The types are `PrivateToolSpec` for the tool and `PrivateToolTurn` for the turn its `run` gets; no other tool's turn has `keepPrivate`.
- For plugins: `isPrivateTool` says of a tool's name whether the tool is private or one of the task ledger's, so a plugin that shows progress or transcripts to other people can leave those calls out.
- On a `claude-bridge` model, which replays the stored history as it is, the core refuses another person's turn once the conversation holds a private call.
- A host with `appearance.pocket: true` gets this with the upgrade: every knight works with the owner's notebook. It lists, searches, reads, writes, changes, archives, restores, pins and shows notes, at once and without asking. A turn reaches the notebook of the owner it acts for; a schedule's turn that of its maker; a Webhook post's turn that of the host's one owner, and none on a host with several. Admins and members have none of these tools, and what a knight reads or writes there is hidden from other people's turns.
- The notes a knight worked on stand in the conversation as cards that only their owner sees, below the answer of that turn: in a knight's room and in a task's conversation, also on a campaign's own page. A run that posted nothing is one line with the knight, what started it and the time. What a knight did for its owner on Discord stands on such a line in the coordinator's conversation. A card shows the note as it is now, or what changed in it; it can be undone, put back and, on a wide screen, written in where it stands. Undo keeps what was written since. Where the same paragraph was changed again, or it is not certain where the change belongs, the note stays as it is and the earlier text is offered.
- An open note lists what knights did with it under **Changed by knights**, the newest first, and each change can be looked at and undone there too. When a knight and the owner changed the same words, both texts stay until the owner chooses, and the note says which knight wrote the other one.
- Each change of a knight in the notebook is recorded with what the note said before, the knight, the conversation and what started the turn. Nothing is deleted: a knight can only archive a note.

## [0.64.0] - 2026-12-23

### Fixed

- An agent has `schedule_create`, `schedule_list`, `schedule_update`, `schedule_cancel` and `delegate_task` in its task conversations, as in its own room; before, the host logged `selected tools missing` and ran the turn without them. A due schedule and a delegated report start a new turn in that same task conversation, for the owner who set them up, after any running turn of the task. The turn is shown as a handoff, never as something the owner wrote, and it approves nothing.
- A task's schedule runs only while the task is open, its assignment and agent are unchanged, its conversation is started and not closed, and its creator is still an owner; otherwise the run is skipped, `last_status` says why, and its precheck does not run. A recurring schedule runs again once a completed task is reopened under the same assignment. In a turn that a task's Webhook post started, the agent can list schedules but not create, change or cancel them, nor delegate.
- Cancelling, pausing or changing a recurring schedule now also stops a run of it that is still waiting, in every room as in a task conversation; before, a due run waited behind a running turn and then ran anyway. `last_status` says that the schedule was paused or changed while the run waited. A run that already started is not stopped.
- The schedules pane names a task's schedule by the task's title and its agent and links its conversation, and the task's page shows the task's schedules with the next run, on a phone as a row of its task menu. The schedule of a finished or reassigned task stays listed there, so you can cancel it. An approval card that saves a precheck script for a task names the task and its agent, and Discord's schedule list says `a task conversation`; neither shows the channel key.
- A task conversation shows a due schedule by its title and task, and a delegated report by its title, with the full text the agent received one tap away.
- For plugins: `taskConversationOf` returns the conversation ID of a task conversation's channel. `ChannelClaim.backgroundRefusal` may return a promise, and a claim that queues its own background turns sets `queuesBackground: true`.

## [0.63.0] - 2026-12-23

### Added

- A note's header invites a knight to write along: one at a time, fixed entries included. It reads the note while it is open and proposes changes, each shown under its paragraph with what goes, what comes and why. "Use this" puts it in the note, with undo, and "No thanks" drops it. The wall shows who writes along and how many suggestions wait.
- Logging out first sends the notes that wait on the device, and asks before it drops any that could not be sent. They were dropped without a word before.
- With `appearance.pocket: true`, the task workspace shows the notebook as its own page: a wall of paper cards with search, an archive and a box at the bottom that keeps a thought as soon as you press Enter. A wide screen opens a note beside the wall, and a button in a conversation opens the notebook as a panel at the right.
- The notebook's menu sorts the notes by last edited, last created or title, with pinned notes first. The device remembers the choice for each login.
- A note saves while you type. Without a connection it stays on the device, marked "Waiting to be sent", survives a reload and goes out when the server answers again; the copies are deleted when the login changes or ends. Changes made on two devices merge when they touch different paragraphs. Otherwise both texts are kept until you choose. Two tabs that write on one note without a connection each keep their own copy, and the next page you open brings them together the same way.
- Words left in the notebook's box are still there after a reload. If you log out first, they are saved as a note.
- Swipe a card sideways to archive it, with undo. "Make it a task" creates a linked task from a note, with or without a knight, and can start it. The task links back to its note, and a task's menu can make a note.
- An owner can invite one knight to a note in the private notebook (`appearance.pocket`). While the note is open, its title and text go to that knight's model, which proposes changes to single paragraphs. Nothing changes in the note until the owner takes a suggestion, and sending the knight away stops a reading in progress.
- `COMPLETIONS` (`Completions`) asks one of the host's models a single question outside every conversation. The model reads only the system prompt and the text of the request; the call has no tools, history or memory and is stored nowhere.
- Set `appearance.pocket: true` in the task workspace with legacy navigation off to give each owner a private Markdown notebook. Owners can pin, search and archive notes, see changes across open pages and create linked tasks with a description without starting a turn. A note made from a task starts with its title and description.
- The `TaskLedgerView.create` guard now receives the new task ID as its second argument so callers can save a link in the same transaction.
- Only a version that knows the pause keeps to it. An older version ignores it and runs a paused schedule when its time comes. This happens after a rollback, and during an update while an older host still runs on the same database. Before a rollback, cancel the schedules that must not run; during an update, stop the older host before you pause one.
- The schedule list in Discord says which schedules are paused. A host whose own `ScheduleStore` does not store `paused` refuses to pause a schedule instead of reporting it as done.
- `COMPLETIONS` rejects with a `ConfigError` when the host has no such model. The models that Pi packages bring can be asked as soon as the host's services start.
- A note says when its knight cannot read it because the host does not have the knight's model. The reading stops when the note's page is out of view for a few seconds and goes on when the page is back. A suggestion that would bring invisible or direction-changing characters into a paragraph is dropped.
- Pause a schedule from the task workspace or with `schedule_update` and resume it without replaying missed runs. A run already in progress can finish. If a one-time reminder expires while paused, set a new time before resuming it.
- The web console translates schedule results and the default sender of system notices into Traditional Chinese. List previews show plain text without changing the original messages.

### Changed

- A task workspace (`appearance.openCoordinator` with `taskLedger()`) has a new shell. The conversation, the tasks and everything else are places on a bottom bar (phone) or a rail (wide screen), and each page stays open behind the others: a switch keeps its scroll position and its draft and loads nothing again. On a phone a room or a task slides over its list and follows the finger back. Hosts with `legacyNavigation`, and hosts without a task workspace, keep the shell they had.
- In that shell the fixed entries switch in the header of the conversation, and yolo and long-running are one line under it, which opens a sheet that turns each off. Long names stay on one line there, and the open entry keeps its name the longest.
- New look `vellum` for `appearance.look` and the look picker: ink blue with one gold, serif headings and filled shapes, in light and dark. A look a device picked under another host look does not hide a host that now uses `vellum`.
- The tasks of a task workspace stand in five sections: what needs you, what is in progress, what is set aside, standing tasks with the conversations that have a schedule, and the recent conversations of the last 30 days. Each row is in one section only, says on one line which knight has it and how it stands, and shows what is unread. Reading a conversation there marks it as read. The rows appear once all of them are known, and stay in their places while the page reconnects.
- Past and archived work is a list of its own behind one row, newest first, and reads on as you scroll. Search covers both and says which results are past.
- `TaskSummary` has `standingDecision` when a standing request is drafted and waits for the owner's decision, and `GET tasks/sources` takes `current=1` for only the segment each open room continues.
- In the task workspace a task that has not started names its knight as "Knight", not "Rule".
- In the steady shell a task opens as its conversation, drawn as the coordinator's: the newest messages in view, older ones read in as you scroll up, and the box to go on under them. The head names the way back, the knight and how the task stands, and offers the one step that fits now; everything else is in the menu beside it. The description, handoff, progress, history and conversations are in an overview tab next to the campaigns and the completed to-dos.
- What waits for you stands at the end of the conversation: an approval, a question, a standing request to decide, or a turn that ended with an error, with its reason and a way to try again. Such a turn reads "Stopped by an error" in the task list, the head and the status card alike, and no longer claims that the knight asked something.
- When a turn fails after its message was saved, the card of the failure is all that says so: the message stands in the conversation and is gone from the box, for a first message, a reopened task, a campaign and "Try again" alike. When it is not certain that the message was saved, it is back in the box, with one note to look at the conversation before sending again. The same holds when the answer was lost while a knight worked, as on a phone that sleeps or behind a proxy that ends long requests: a message that arrived leaves the box as soon as the conversation shows it.
- A new task is a short sheet: what is to be done, who takes it, and whether to keep it for later or start. What was typed is kept when the sheet closes, and if it could not be saved the sheet says so beside it.
- `GET tasks/:id/conversations/:conversationId/history` takes `latest=1` and `before=` to read back from the newest message and answers with `earlier`, and a status card has `failure: "timeout"` when its turn ended at the time limit. While a host of an older version writes to the same database, a turn that it ends with another error can still be shown as ended at the time limit.
- `POST tasks` takes a `requestId`: sent again after a lost answer it returns the task it made, so pressing Start twice makes no second one. The first message to a knight and a handoff send one too. If that task was made of other words, or something has happened to it since, it is left as it is: the page says that it was already made and keeps what was typed, and sending again makes another task. Status cards and a note's tasks have `standingPending`, `standingDecision` and, for a standing task, `nextRun` with the time zone it is told in, `nextRunZone`, so a task reads the same in the task list, on its page, on its card and on a note.
- A sheet left open on a page of the steady shell closes when that page goes out of view, where it kept the next page from taking any press. One that holds what you typed or chose, such as a branch task, a prompt or a skill, is there again with it when you come back, and so is a URL that is shown only once. What you typed in "Edit task", "Update progress" or "Assign knight" is in the form when you open it again, until you save it or close the form.
- What a task's write that went wrong says waits on the page it belongs to, whatever you do elsewhere meanwhile, and is gone once you have seen it and go elsewhere. A write that a reconnect cut off is told there too. A branch whose quoted message is deleted keeps what you typed, says that the passage is gone, and can be saved without it. A branch or a handoff that is saved after you left its page is done with, and takes you nowhere.
- In the task workspace, More groups files and schedules, knight tools, external connections and personal settings. Open the roster to edit a knight, or Groups to create or edit a group. Schedule rows show what runs, when and for which knight.

## [0.62.0] - 2026-12-22

### Added

- Owners can search a task’s numbered campaigns on the web, optionally including closing records. They can ask a follow-up in the original thread or send new instructions to start another campaign on the same task without replacing the earlier result.
- Owners can search a task’s campaigns and closing records one page at a time or open either record directly by conversation ID. A prepared session appears in the campaign list only after dispatch.
- Owners can open a to-do from a campaign or a standing task, discuss it and change its assignee without waking a knight. Start work and Stop apply to that to-do alone. The Completed tab searches recorded results and links back to the original campaign.
- Owners can search a task’s completed todos by title or result and read each discussion through the web API. Each result names the agent who completed it and, when recorded, the campaign in which they finished it.
- Owners can open their one-time connector requests from cards in the coordinator chat. Each card shows when the link expires and opens the existing form. Only submitting the form adds the connector.
- Owners can set a fixed entry’s webhook to create one unassigned task per notification without starting work. Both new and existing fixed entry webhooks report notifications without creating tasks by default. Both owner lists show who receives the tasks. Any owner can choose to receive future tasks or turn off filing without changing the URL or moving existing tasks.
- Set `fixedEntry: true` on an agent in `agents` to let an owner create an unassigned task by asking in that agent’s room. The agent keeps its own profile and cannot read or manage other tasks from the room. Neither fixed entries nor the coordinator can receive new task or to-do assignments on that host. The coordinator keeps its management tools, and existing assignments stay in place.
- Standing tasks can now run on the last occurrence of a weekday each month, such as the last Friday at 16:00. The new `StandingRecurrence` type and the Web API accept `{ "kind": "monthly-last-weekday", "weekday": "fri", "time": "16:00" }` as a schedule. The task keeps the time zone in effect at confirmation.
- The task board shows how many schedules and unfinished to-dos each standing task has, with the next run in the time zone set at confirmation. A one-time schedule shows its campaign number only if that schedule started the campaign.
- The task board now lists each standing task once, with its schedules and unfinished to-dos together in the overview. You can pause or remove an individual schedule and start a campaign manually even when no run is scheduled.
- Owners can request a standing task or review a knight’s proposal from the task board. Before confirming, they can edit the coordinator’s draft, choose a knight and schedules, and see which unfinished items will carry over from the campaign they select.
- The coordinator can suggest an assignee and one or more schedules in `task_standing_review`. The owner can edit these suggestions alongside the proposed duties before confirming the standing task.
- The owner’s task list and task details now flag pending requests to make a task standing. The coordinator can use `task_standing_review` to record what it found when checking for similar work and draft a long-term handoff. The owner can read the draft alongside the original proposal and edit it before confirming.
- `TaskLedgerView.listPage({ limit: 25 })` and `GET api/tasks?limit=25` return up to 25 tasks at a time, with or without a search query. Choose a `limit` from 1 to 100 and send the workspace’s `x-task-principal` header on each web request. When `more` is true, repeat the same filters with the returned `cursor` to read the next page. `list()` and requests without `limit` or `cursor` still return the full list of matches.
- Owners can see who registered a todo and page through its assignments, even after completion. Older todos without a recorded creator leave that field blank.
- `ManagedApprovals.adapter` can now keep a login under watch after the approval request returns. The optional `lifetime` hooks recheck the same login before dispatch and execution and release the watch when the queued operation ends.
- On hosts with shared approvals enabled, owners can review and answer eligible requests in the main knight’s chat without sending a message. Each card names the source and requester, and shows the decision separately from the result.
- Hosts can opt in to managed approvals for selected tools with `webConsole({ managedApprovals: { tools } })`. The original Web card and the approval service share one decision for each tool call, even after the grace period. Approving a call starts no new turn. Each group member's call has its own Stop target. A scheduled approval covers only the call from that run.
- With managed approvals enabled, Web clients can list the requests a person may answer, read a decision receipt, and stop a specific operation when the source permits it. Clients that offer `roundtable.approvals.v1` receive `approvals_changed` without card contents. The built-in push sender can include a card reference in an existing notification after it verifies the recipient’s access.
- Owners can review proposals in the web API and turn a task into standing work with one confirmation. They choose which campaign’s unfinished todos to carry over and can edit the brief, assignee and schedules before confirming. Pausing or removing the last schedule leaves the board available for a manual start.
- Owners can use the web API to page through campaign and standing task boards, read results, join a discussion, and create or reassign a todo. Assigning a todo does not start work. Owners can start a single item and stop that specific request.
- Owners can manage webhooks from a fixed entry, a task or the Webhooks page. A fixed entry reports notifications by default. Owners can see who receives new tasks, choose to receive them instead or turn off task creation without changing the URL. Choosing a different destination creates a new URL. The old URL keeps sending to the original destination until you revoke it or it expires.
- Set `archivedHistoryOwnerId` to let one signed-in owner search and read archived agents’ and helpers’ web conversations through `GET api/archive/history` without restoring them. Each start-over marks a separate conversation. The built-in agent server now offers `AGENTS.archiveSources` to check the owner’s linked identity and the archived agents’ creation times in the same snapshot as the caller’s session.
- On hosts that enable the task workspace, **New task** lets you open a blank chat and start with your first message, or write and save a handoff to confirm later. You can branch from readable history without restoring it; the assigned knight receives the confirmed handoff, not the original conversation or its attachments.
- Owners can save a handoff through `POST api/tasks` and start the confirmed revision once with `POST api/tasks/:id/start`. For a branch, the server checks the owner's source access without granting it to the assigned agent.
- On hosts with the task workspace, owners can search their existing web conversations through `GET api/tasks/sources` and open the exact conversation even after a room starts over. Only the current conversation shows upcoming schedule reports.
- `AGENTS.workSources` checks the owner's live grant and identifies active agents and groups by their creation time.
- Owners can resume the current conversation through `POST api/tasks/sources/:room/resume`. The server rechecks the conversation and the owner's access before delivery, so a message cannot reach a new conversation started in another tab. If the server saves the message but refuses delivery, the original text stays in the conversation marked `cancelled`.
- Surfaces can submit a guarded message through `ConversationPort.handleGuarded` to a claim that implements `ChannelClaim.admitGuarded`. The `record` option on `AgentServer.workSources` lets a surface save the message in the transaction that checks the owner's access and the room's identity.
- Open a to-do on a phone or desktop to see who created it and who reassigned it, even after completion. The assignment history lists the most recent changes first and keeps them separate from discussion comments.
- Open a knight’s approval notification to review and answer that request without leaving the conversation or losing a draft. Closing the dialog leaves the request pending.
- Owners can create and revoke webhooks for individual tasks. A post reopens a completed or archived task and waits for an assignment if needed. Only one knight works on the task at a time, and a post never approves a pending action.

### Changed

- Core and Web now use `pi-better-show` 0.11.0 for message blocks. Web still shows the exact text before sending a multi-value or hidden-value answer.
- Connector requests in the main chat now show when the single-use link expires, including the time zone. Only **Open form** opens the form. It does not approve the request.
- On hosts that enable the task workspace, the sidebar and phone drawer now show the task board. You can search tasks and existing conversations together, check when the next report is due, and resume a conversation without starting a new task. Earlier segments and archived conversations are read-only.
- In the owner task workspace, switch between fixed entry rooms above the task list and search for past conversations below them. On a phone, open a new task, the board, files, schedules or pending cards directly from the main chat. The action beside a task’s title changes as work progresses, from assigning a rule to starting the knight, stopping a run, completing the task or reopening it.

### Fixed

- Approval cards now show “Untitled task” and the conversation number instead of an internal ID when the matching task has a blank title.
- Fixed entries with the same display name now show each knight’s unique name, including in More entries.
- On phones, Back closes More entries or More settings and returns focus to its button without closing the drawer.
- The web API now withholds campaign and closing records if the owner signs out or loses access while it checks the task source.
- Web search results and message pages now link helpers and dispatch threads to the conversation they came from, even after archiving. The link appears only when the reader can open both conversations and the recorded origin and creation time identify a single segment.
- After a room starts over, owners can still find its schedules and next run times through `GET api/tasks/receivers`. The first new message puts the schedules back on the current conversation in `GET api/tasks/sources`.
- A stalled approval refresh no longer blocks new cards until the page reconnects. If the server cannot confirm a decision or Stop, the console no longer checks the same missing receipt on every update or lets an old list restore the controls.
- The web console now logs one warning at startup if `archivedHistoryOwnerId` is set but the agent server lacks `AGENTS.archiveSources`. The console still starts, and requests for archived history still return 404.
- The Traditional Chinese console now shows the error for an invalid archive history request in Chinese instead of English.
- Live progress updates no longer collapse a to-do’s expanded assignment history or reload its first page.
- Campaign history now shows follow-up questions exactly as the owner wrote them. Only the agent receives the instruction to explain the existing evidence without repeating the work.
- When a webhook opens a campaign, the owner's campaign list now shows the verified notification name instead of the delivery instructions, even after reassignment. The closing result takes its place when the campaign ends.
- Campaign summaries and the to-do board heading stay readable on hover and after a tap. Searching campaign history or completed to-dos no longer triggers automatic zoom on touch screens in the desktop layout.
- If an owner loses access to a room while the coordinator chat loads, the chat no longer shows connector requests from that room.
- Links from the task board and status cards now ask owners to choose between a follow-up in the closed campaign and a new campaign on the same task. The server rejects ordinary messages from stale tabs, even if the campaign closes while a message is queued.
- If a new turn starts while you’re pressing Stop, releasing the button no longer stops the new turn.
- An empty approver list now means only owners may approve or decline a Web card. On private and speaker-only cards, the speaker must also meet the approver and tier requirements when answering. An unauthorized answer leaves the card open.
- Creating a task draft from a source no longer returns a 404 when onboarding steps refresh without changing the owner's access.
- When a knight becomes a fixed entry, existing tasks keep the knight’s name and portrait. Owners can still follow up in conversations where that knight has already worked.
- Selecting the coordinator from the work list on the home page no longer adds a second visit to your browser history. On a wide screen, the message box regains focus.
- After you load more tasks, a status update now refreshes each page of the unfiltered list once, starting with the first page.
- Task webhooks now continue the current assignee's latest idle conversation instead of starting a new one for each post. Closing the conversation or reassigning the task keeps later posts out of that conversation.
- Discord and the web console no longer show an approval when an action becomes reserved for its requester and someone else presses Run during the grace period. The card stays open for a valid answer. Custom surfaces can check the press before showing approval by awaiting `ApprovalOptions.admitNow` when present.
- Bookmarks and status cards now open the exact conversation even when other tasks keep updating and the conversation is past the first 25 tasks.
- If the work list refreshes after you click **Load more**, you no longer have to click again to see the next page.
- The View button stays legible when you hover, tap or focus it. While the app checks an approval receipt, the primary chat holds the card’s place without showing the old request or its controls. If your clock says an approval has expired but the server still lists it as open, the app checks again instead of reporting the card as missing.
- The waiting list and the button for switching requests now show what each approval would allow, without listing tool arguments.
- When a request closes here or in another tab, the dialog checks the result without briefly saying the request is no longer available.
- A late approval on an older card no longer releases a call reserved for someone else, even after the reservation ends. Discord and the web console leave the card open when the check fails. A refused approval no longer tells the model that the turn stopped.
- Custom surfaces must use `PromptWait.approveLate` when present for a late Yes and wait for its text before showing approval or starting a turn. `PromptWait.late` stays synchronous and returns no text for an approval that needs this check.
- If an action becomes reserved for its requester while an earlier card is open, Discord and the web console now leave that card open when anyone else tries to approve or decline it. The requester still needs permission to answer the earlier card.
- Custom surfaces that receive `ApprovalOptions.guardDecision` must check `admitNow` for both choices while the turn waits and close the card inside the guard’s callback. After the wait, use the guard for a decline and `PromptWait.approveLate` for an approval.
- Hosts with `appearance.openCoordinator: true` and `taskLedger()` can set `appearance.legacyNavigation: true` to restore the chat or room list without disabling the task board. Owners can open the board from the list or follow existing task and conversation links.
- Overlapping requests can no longer overwrite a newer OIDC session expiry or treat a session as renewed after you sign out.
- If an action becomes reserved for its requester while the web console rechecks a login, someone else’s approval no longer closes the live card or appears in its history. The requester can still approve the same card. The card also stays open if the console learns during the check that the person pressing Run has lost access.
- If the same host disables an account, lowers its tier, or unlinks its login while the web console checks an approval, the live card stays open and records no approval. Once access is restored, the person can approve the original card.
- The standing task overview now asks you to review the handoff before the first manual start, even if a scheduled campaign has already run.
- The work list now appears beside the coordinator chat when you open the app on a wide screen. Resizing the window keeps your draft in place.
- If a group finishes saving between the two access checks for a scheduled report search, the search now continues without it instead of returning a 404. A new search includes the group if it matches.
- When a group name is reused, the work list no longer shows schedules created for the former group in the same millisecond as the new group. The optional `ScheduleStore.summaries()` method preserves microseconds without changing the `Date` values returned by `all()`.
- If the assigned knight becomes a fixed entry, reassign the task or to-do before starting work or running another campaign. Reassignment alone does not wake the new knight.
- When a branch first runs on a schedule, removing its source no longer hides the branch from its owner. The owner can still read its campaigns and pause or remove the schedule.
- When a schedule runs before the first manual start, the status card and conversation links now open that run’s transcript instead of the draft editor. Stop targets only the selected run.
- The Pi `task_search` tool returns up to 10 tasks at a time (`limit` 1–100) with `more` and a `cursor`; repeat the same `query` and `status` with the cursor to read the next page. A coordinator checking a standing request for duplicate work now reads every page, so a completed match after the first page is no longer missed, and a search whose reader was lost or switched is refused.
- Later pages of a task search (`TaskLedgerView.listPage`, `GET api/tasks`, `task_search`) keep the message and file-name matches of the first page and each session's preview, message count and file name. Messages and files saved after the first page, or still being saved when it was read, appear when you search again without the cursor.
- The task board now removes a branch’s link to the original conversation when the owner loses access and updates the link when the conversation moves into or out of the archive. A delayed response can no longer bring back the old link.
- Opening a new conversation or stopping a repeat campaign no longer brings back a link that the task board has removed or redirected.
- After a reassigned standing task runs with one-time approval, you can still ask about the closed campaign. The campaign list and conversation no longer offer to run the task again under the previous assignment’s approval.
- On hosts without standing task support, opening a closed campaign no longer requests unavailable standing settings. You can still ask follow-up questions.
- The standing review tool names the host’s time zone when the coordinator drafts a schedule. If another knight now has the suggested knight’s name, the task board explains why the owner must choose a different knight.
- If the document or knight has changed since you approved a standing draft, the first manual start now asks you to review both. Confirming sends the document once without changing the schedule or future handoffs.
- After a saved task becomes a standing task, owners start new handoffs from the task overview even if they changed knights during conversion. Sending the first message in a previously prepared conversation no longer shares unconfirmed draft edits with the knight.
- After reassignment, a standing request still shows the original campaign’s unfinished items but no longer says that campaign can continue working.
- If a standing request or decision gets no reply, the owner can check its status and try again without reloading the page. Checking never resends the request or decision.
- A pending request no longer opens an unrelated campaign at its oldest message. The task board distinguishes requests awaiting review from those ready for the owner, and the confirmation form names the campaigns that keep their own lists.
- A standing request made from a conversation opened through the task board or a status card now identifies the exact campaign. While the request is pending, the knight cannot close that campaign with unfinished to-dos. The owner still chooses which campaign’s to-dos to transfer at confirmation.
- Owners can manually continue a task after assigning it to someone else during conversion to a standing task, even after removing the last schedule. The new campaign uses the document confirmed at conversion, not later draft edits.
- A standing task no longer offers a repeat after reassignment, even if it returns to the same knight. Pausing or removing a schedule refreshes the owner's other tabs. The Traditional Chinese label for a paused schedule now differs from the pause button.
- The coordinator chat now removes a draft’s status card when the owner loses access to the original conversation, even if the task’s status hasn’t changed.
- If the owner signs out or loses access while the web API checks a task’s source or revision, the API now withholds task details and stops pending edits and handoffs. Changes already saved stay in the task history.
- On tablets, the task search box and message composer now keep their 16px text even when the screen is 800px wide or wider.
- You can stop work you started even after the to-do becomes read-only. If access lapses, Refresh checks the campaign, to-do and discussion again before showing Stop, without restoring old drafts or restarting work. Files no longer checks unsupported to-do links on older hosts.
- The Completed tab shows the task’s total even during a search. On phones, a note below the campaign list explains that it shows only unfinished to-dos.
- When you make a reassigned task a standing task, the preview now counts and lists unfinished items from the earlier campaign you choose.
- If a schedule pauses before a branch first runs and its source becomes unavailable, an open tab can no longer show the draft’s conversation, files or status, start work, or use that conversation to create another branch. Branches that already started remain available to their owner.
- The waiting card notification stays centered over the conversation as it appears and when you press it.
- The Web console no longer returns approval receipts for excluded conversations, even if the host excludes a conversation while the console is checking access.
- After access returns, a new search finds the task or conversation without reopening the board. Drafts removed when access ended stay deleted.
- On the new board, New task offers a conversation or a handoff without a separate Blank task option.
- On phones, swipe right from a task or an earlier conversation to open the task board without leaving your draft.
- Creating a group while someone searches for scheduled report destinations no longer interrupts the search with a 404. The new group appears on the next search if it matches.
- When an owner restores an archived agent or group, old work links open the original conversation read-only. If the room log fails to save a start-over divider, the old conversation stays read-only even after the host restarts.
- If the sending tab disconnects after the server accepts a resumed conversation, other tabs with access now show the owner's message before the reply. The reply no longer triggers a push notification as if nobody had asked for it.
- `ConversationPort.handleGuarded` now calls the optional `onAccepted` callback after the final claim check, before the turn proceeds.
- On hosts that enable the task workspace, Back from Files and other shared pages returns to the conversation you left, with your reading position and unsent text intact. A file bookmark takes you back to the coordinator chat.
- Work and archive searches now keep the next page’s URL short even when thousands of messages are being updated or deleted. Messages and rooms that become visible after the first page wait for a new search instead of displacing a result or causing a 404. Searches can now page through gaps left by deleted messages or reserved IDs, even when the IDs span more than 65,536 separate ranges. Each endpoint keeps up to 256 paged searches for at most 15 minutes, sharing a budget of 65,536 room and exclusion records and 4 MiB for message ID ranges and bitmaps. Each search counts every room and thread in its scope, including those with no matches. If the server cannot fit a single paged search in that budget, it returns a 404 instead of a partial page. If a search expires or the server evicts it to make room for another, repeat the query without the cursor.
- Work and archive searches could miss the first message sent in the same millisecond that a group or agent was created. New messages now keep microsecond timestamps so a room can show that first message without including earlier messages from a room with the same name.
- New messages could make a conversation disappear from the next page of work or archive search results, or make the request fail with a 404. For `GET api/tasks/sources` and `GET api/archive/history`, repeat the query with the returned `cursor` to keep the original order, or omit it to see new messages. The older `before` parameter still pages through live results.
- Work searches match a thread’s title and messages but ignore its internal `thread.<uuid>` name.
- Work searches now recheck thread titles in one batch per access check instead of querying each thread separately.
- Owners can now open Webhook settings from a standing task's heading on phones and desktops. The panel shows the task name first and keeps the full ID in the details. When the latest message is a webhook notification, the conversation preview names the webhook instead of showing instructions for the knight.
- A slow permission check or card button lookup no longer delays other readers in a host room. Each subscription receives cards, updates and messages in order, and leaving the room cancels its unfinished deliveries. Rejoining still shows open questions.
- If you save a standing draft without an assignee, you can reopen the handoff from the overview and choose a knight before the first manual start.
- If the host stops supporting standing requests while the task board checks a new request or retry, the board no longer sends it. A request from a conversation also stops if the host drops campaign support.
- If the reply to a standing task confirmation is lost, the task board now checks the saved assignment and your edits before reporting whether the decision matched.
- The standing overview no longer offers a manual start when the current title, description and handoff are all blank. You can still edit a draft before its first campaign or repeat a campaign from the confirmed handoff.
- Starting a standing draft from its overview now opens the conversation you started. Stop targets that run even if another conversation opens later.
- When a refresh finds the owner’s missing standing request, the task board clears the retry notice and stops any retry it has not yet sent. After cancelling that request, the owner can start a new one. A knight’s proposal in the same campaign no longer counts as the owner’s request.
- The approval dialog’s Close button stays readable when you hover over it, press it, or focus it with the keyboard.
- Choosing a waiting question in a conversation now brings it into view there, even when it came from a thread.
- An approval notification can reuse an open tab after a hard reload and still open the original request after sign-in.
- The dialog now distinguishes a lost connection from a missing request and explains what closing it does before the decision buttons.
- If the first turn in a new task conversation fails or stops before a reply, the next Webhook notification starts a new conversation instead of returning to an older one.
- If a campaign follow-up fails or stops before a reply, the next task Webhook notification starts a new conversation instead of returning to a legacy conversation.
- On phones, Forward reopens More settings or More entries after Back closes it, so the next Back still closes just that menu.
- Long knight names no longer stretch the fixed entry buttons. When entries share a title, the buttons show a short part of each name that tells them apart, and More entries lists the full names.
- Readers who cannot leave a host room until they complete a required step no longer miss open questions or new messages when the restriction lifts. If a permission check is still in progress, delivery waits for the latest check to confirm they can read the room.
- Readers who keep access to a host room no longer miss messages or cards when a custom verifier changes their roles in place.
- The standing draft editor again explains that saving does not notify the knight. If the document or knight changes, you must confirm both before work starts.
- Approvals opened from a task now show its title and conversation number instead of an internal ID when the task status matches the assignment. The approval card also shows the agent’s portrait when available.

### Security

- Signing out on another host before dispatch now stops the knight from acting on a pending task message, resuming a task, answering a follow-up or starting another campaign. Signing back in as the same owner does not revive the request. Messages already saved stay in the conversation history.
- For a branch that has never run, the console now rejects the first manual confirmation if the owner loses access to the source before the console saves it. If access ends after confirmation but before dispatch, the owner keeps the confirmed branch and the knight does not start work.
- If access to a source ends during the final login check, the web console now hides drafts that depend on it, including their previews and standing settings. Tasks that have already run stay on the board without the source link.
- If the owner loses access to a required source while a draft edit waits for the task lock, the web console now rejects the edit without adding a revision to the task history. If access ends while the owner tries to start the draft, the console no longer reveals whether the revision is current or the draft is ready to start.
- If the owner loses access to a draft’s source before the console saves a standing request, decision or schedule change, the console now rejects the change. Previously, a confirmation could reassign the task, replace its brief and schedule a run even though the console returned 404.
- Signing out on another host before dispatch now stops the knight from starting a draft or repeating a standing task. A handoff already saved in the conversation stays in its history.
- When a custom verifier changes roles during a first room subscription, the server now waits for confirmation before sending messages or cards under the new roles.
- Signing in again no longer grants access to a host room based on a previous login. When a connection reports a change of identity or roles, the server pauses delivery until the room confirms that the reader still has access.
- If a login now belongs to a different person, the web app disconnects and verifies the new identity on reconnect. The server immediately stops sending messages to the old connection and drops its pending actions.

## [0.61.0] - 2026-12-16

### Added

- Owners can open the task board from the coordinator chat, assign a rule now and start work later. They can also reopen a completed or archived task in its original conversation and download files from earlier replies.
- The coordinator chat opens full screen at the app root when `appearance.openCoordinator` is on and the room is listed. On hosts with a task board, each task conversation has one status card that opens that conversation. Routine updates stay in place, and a card that moves to the end leaves the message you’re reading in view.
- Hosts can set `appearance.openCoordinator` to `true` to tell the web app to open the coordinator’s room on entry if the visitor can see it. The configured home list remains the fallback.
- The owner's task list can show where each conversation left off without loading the full transcript. `book.list({ previews: true })` returns a short preview and message count for each conversation with messages. Assigned workers receive neither.
- With `appearance.openCoordinator` on and `taskLedger()` registered before the web console, each owner can search and manage their own tasks through `api/tasks`. An owner can save a blank task or assign it to a knight without opening a session or starting a turn.
- The task board lets you search past tasks and read a paused conversation without waking its knight. Each conversation keeps its own draft while you switch between tasks.
- With `appearance.openCoordinator` and `taskLedger()` enabled, the coordinator chat refreshes each owner’s status cards from `GET api/tasks/status` on reconnect. The owner’s sockets receive a `task_status_changed` signal without task contents.
- Owners can open separate conversations for the same task through `api/tasks/:id/sessions` and stop a turn in one without interrupting the others. They can resume a completed or archived task in its original conversation, or read earlier conversations and download their files without restarting work. If the task changes or the login expires while a request waits, the knight does not start that turn.
- A task card opens the conversation it names, even after reassignment. Switching conversations on the task board keeps each draft with its own conversation.
- You can create a blank task and choose a rule later without starting work. When you reassign a task, the new knight receives only the summary you write, not the previous conversation.

### Fixed

- If you stop a task message before it reaches the conversation history, the web app keeps your text as an editable draft in that conversation. It does not mark the draft as failed or resend it automatically. Messages already in the history stay there without a second copy in the composer. Plugins can check for `unsaved: true` on a stopped `TaskConversation.run` result to tell when the ledger never recorded the message.
- Status cards in the coordinator chat show “Untitled task” for a blank title and use the knight’s display name when available. If a task has several conversations, each card shows the same conversation number as the task board.
- Task cards show the conversation number from the first turn, so opening another conversation in a different tab no longer leaves the first card unnumbered.
- New task handoffs use the web console’s language for the task, description and handoff labels.
- Stop now applies only to the task turn shown when the owner pressed it, including that turn’s helpers. If the request has been saved but has not started, Stop cancels it and keeps the message in the conversation. Restoring a knight or starting another turn can no longer send a revoked request to the runtime. A pending action still needs a fresh decision from the owner.
- Archiving a knight now marks interrupted task conversations as stopped. After restoring the knight, the owner can send a message in the same conversation without starting a new one.
- When the host confirms that the process running a task turn has exited, the owner can type again in the same conversation. The card stays in place, and the host keeps the saved message without sending it again.
- If another tab switches accounts, the old tab can no longer load the new account’s task cards or save a draft to its task list.

### Security

- Room progress no longer previews task ledger arguments, and the web console omits ledger calls and results from live and archived transcripts. Plugins can identify these tools with `isLedgerTool` from `pi-roundtable`.
- The web console now rechecks required account links before saving changes or returning private task data. If an owner unlinks a required account or signs out of the current OIDC session while the core checks a task assignment, the console uses the new synchronous veto on `TaskConversation` to prevent the pending request from recording a message, starting a turn or stopping one.

## [0.60.0] - 2026-12-15

- Release in lockstep with pi-roundtable 0.60.0 (Agent inbox for handoffs and sandbox reports); no package-specific behavior changes.

## [0.59.0] - 2026-12-13

- Release in lockstep with pi-roundtable 0.59.0 (Discord progress and scoped stop controls); no package-specific behavior changes.

## [0.58.0] - 2026-12-13

- Release in lockstep with pi-roundtable 0.58.0 (webchat pi-better-show blocks); no package-specific behavior changes.

## [0.57.1] - 2026-12-11

### Fixed

- The knights' `webhook_create`, `webhook_list` and `webhook_revoke` tools reach their turns: `webConsole` put them on the plugin object, where the host never read them, so no agent had them since they were added in 0.39.0. Setup now contributes them while the `rooms` pane is on.

## [0.57.0] - 2026-12-08

- Release in lockstep with pi-roundtable 0.57.0 (Unified turn assembly: channel-context images reach the turn, read_attachment reads images and channel files by id); no package-specific behavior changes.

## [0.56.0] - 2026-12-06

- Release in lockstep with pi-roundtable 0.56.0 (web chat stamps client calls with their send id); no package-specific behavior changes.

## [0.55.1] - 2026-12-05

### Fixed

- In an `options` block, the Other comments box's focus ring is no longer hidden under the option cards (pi-better-show 0.10.4).

## [0.55.0] - 2026-12-03

- Release in lockstep with pi-roundtable 0.55.0 (sandbox: opt-in shell and network for Pi channels); no package-specific behavior changes.

## [0.54.1] - 2026-12-03

- Release in lockstep with pi-roundtable 0.54.1 (webchat ignores late answers to settled calls); no package-specific behavior changes.

## [0.54.0] - 2026-12-03

### Added

- `runner` runs `bash`, `read`, `edit` and `write` in the runner container for every conversation except the owners' own: the owner's direct messages, and an agent's conversation only the owners reach (`AgentSessions.ownersOnly`: its room on a surface that declares its agent rooms the owners' alone, `ChatSurface.agentRoomsOwnersOnly`, which pi-roundtable-web does, and a temp knight's room there made in its parent's room). A room on a surface that does not declare it runs in the runner. That covers agents' Discord channels and threads and groups' rooms and seats on a full-tools host, and personas whose selection names those tools on a chat-only host. Without `runner` nothing changes. Set `{ driver: "docker", image }` and the host starts the container itself with no network. Set `{ driver: "socket", socket }` to reach a sidecar. Optional settings cover the time and output limits, how many idle days a workspace is kept (`keepDays`), and the tier those tools need there (`minTier`, default `member`). In those sessions the tools work in the conversation's workspace in the runner. A temp knight works in the workspace of the parent turn that made it, as it shares the workspace on the host, until that origin is gone (`AgentSessions.runnerHome`); from its next turn it then works in its own. A bash output too long to show is kept whole in the workspace's `.tmp`, and Pi's `grep`, `find`, `ls` and `powershell`, which would reach the host, are not there: a selection that names one is refused. `attach_file`, `generate_image`, the Discord tools' file paths and pi-roundtable-drawing's saved pictures reach that workspace through `ToolTurn.workspace.files` (`WorkspaceFiles`, `WorkspaceFile`), never through the host's disk. The core's `runner-shell` rule holds what the shell rule holds. When the speaker is below the owner, only that speaker can answer the card. An owner's card works like a host shell hold, and yolo mode judges `runner-shell.<class>` as `shell.<class>`. Idle workspaces are removed at start and once a day, and a conversation that retention deletes takes its workspace with it. Plugins read the setting as `context.env.runner` (`RunnerSettings`; the configuration's form is `RunnerConfig`, with `RunnerDriverConfig`). `roundtable doctor` reports whether the runner is reachable. pi-roundtable-webchat lets a persona's selection name the four tools on a chat-only host when `runner` is set.

## [0.53.6] - 2026-11-29

- Release in lockstep with pi-roundtable 0.53.6 (model image limits and client call auditing); no package-specific behavior changes.

## [0.53.5] - 2026-11-24

### Changed

- Diagrams in a document page draw with the page's own colours in the light and dark schemes, so label boxes match the page and labels keep their contrast, and their padding is tighter.
- A diagram carries alt text, a title and a description that name its type, its node count and its first edges, in English or Traditional Chinese, for screen readers.
- A diagram much wider than its panel keeps its own size and the panel scrolls sideways instead of shrinking it to unreadable text.
- Updates pi-better-show from 0.5.0 to 0.8.0.

## [0.53.4] - 2026-11-21

### Changed

- Every Markdown view draws a fenced code block with one shared element, `CodeBlock`, whose button copies the code: a message and a host room as before, and now a skill document too, which had its own block without the button. On a screen with a mouse the button shows faintly until the block is pointed at, instead of not at all. The message menu's "Select text" sheet shows the text in a read-only field, which keeps its own selection, so scrolling a long message while selecting no longer loses what was picked; its Close and Copy all buttons stay in view below the field.

## [0.53.3] - 2026-11-20

### Changed

- The chat home's "All features" holds three groups (Organize, Work, Knights) instead of four. Profile, Settings, the scheme and logging out were already in the menu under the person's picture; Connectors joins them there, and the System group is gone. The Waiting tile is gone too: the cards waiting keep their button in the home's top row. On a wide screen the popover is a compact menu, an icon and a label per row in two columns; a phone keeps the sheet of big tiles.
- The home no longer shows "Receiving live updates" while the connection works; while it is lost, the top row says "Reconnecting…".

### Fixed

- On a wide screen a room's header and the chat column beside it no longer scroll out of view: a block's screen-reader text (forms, tables, checklists) was placed against the room instead of its message list and stretched the room past the screen, so bringing a message into view moved the whole frame. The message list now holds what a message positions, and a page that fills the screen clips instead of hiding its overflow.
- In the chat column beside a room, the top row (the person's picture and "+") stays at the top while the list scrolls, and the bottom bar (all features and search) stays at the bottom even when the list is short.

## [0.53.2] - 2026-11-19

- Release in lockstep with pi-roundtable 0.53.2; no package-specific behavior changes.

## [0.53.1] - 2026-11-18

- Release in lockstep with pi-roundtable 0.53.1 (a reply's reference names the channel of the message it quotes); no package-specific behavior changes.

## [0.53.0] - 2026-11-18

### Added

- Agents get `connector_list`, `connector_add` and `connector_remove` for the owner's MCP connectors, and none takes or shows a connector's URL. `connector_list` gives each connector's name, host, tool count and purpose. `connector_remove` is held under a new rule, `connector`, which yolo mode never approves; its card names the connector and its host only. `connector_add` takes a name and purpose only. With pi-roundtable-web it returns a one-time link (an hour, single use) to the connectors page's add form, filled in, where the owner pastes the URL; the asking conversation then gets a follow-up with the outcome. On Discord it points the owner to `/<root> connector add`.
- The web console stores those add requests (never a URL) in `web_connector_add_requests`, serves them under `api/connectors/requests/<id>`, and opens the add form at `#/connectors?add=<id>`.

### Changed

- The chat home in the side column keeps its pins and its folder tabs to one row each. Five pins share the row and more scroll sideways, so no pin sits alone on a second row; the folder tabs no longer wrap but scroll sideways as on a phone, shorter (36px) and tighter there, as a pointer needs no 48px target.

## [0.52.3] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.3 (a turn the shutdown cuts before it answers leaves its message; claims without stop are stopped through the runtime); no package-specific behavior changes.

## [0.52.2] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.2 (catch-up promises only what routing refuses; every waiting message refused at shutdown; configurable abort grace and refusal cap); no package-specific behavior changes.

## [0.52.1] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.1 (Discord catch-up answers drain-time messages once); no package-specific behavior changes.

## [0.52.0] - 2026-11-17

- Release in lockstep with pi-roundtable 0.52.0 (Discord catch-up of messages missed during a restart); no package-specific behavior changes.

## [0.51.2] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.2 (attachment text keeps caller bytes, bounded PDF worker, card form merges only changed fields); no package-specific behavior changes.

## [0.51.1] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.1 (card form privacy, forms first, attachment text); no package-specific behavior changes.

## [0.51.0] - 2026-11-17

- Release in lockstep with pi-roundtable 0.51.0 (card presses answer first; attachment metadata and DISCORD.readAttachment); no package-specific behavior changes.

## [0.50.2] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.2 (late card answer keeps its thread); no package-specific behavior changes.

## [0.50.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.1 (channel context conversation callback guarded; sandbox refuses it); no package-specific behavior changes.

## [0.50.0] - 2026-11-16

- Release in lockstep with pi-roundtable 0.50.0 (per-conversation channel context); no package-specific behavior changes.

## [0.49.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.49.1 (starter review fixes); no package-specific behavior changes.

## [0.49.0] - 2026-11-16

- Release in lockstep with pi-roundtable 0.49.0 (channel context can include a thread's opening message); no package-specific behavior changes.

## [0.48.1] - 2026-11-16

- Release in lockstep with pi-roundtable 0.48.1 (Voice links recover when they stop hearing after a resume; the turn note no longer discourages ask_user cards); no package-specific behavior changes.

## [0.48.0] - 2026-11-15

- Release in lockstep with pi-roundtable 0.48.0 (opt-in Discord voice); no package-specific behavior changes.

## [0.47.3] - 2026-11-13

### Fixed

- A knight's row on the chat home and in the room drawer marks its Yolo and long-running modes again, with the same bolt and timer marks as the switcher, so a swipe that turns them shows on the row.

## [0.47.2] - 2026-11-11

### Changed

- Every segmented choice of the console (the color scheme and look in settings, the round table's animation or chat switch, a knight's build) is one shared `Segmented` component, with the same `size` and `tone` the other form fields take.
- The rooms page's search button now has an accessible name on a phone, where its words are hidden.

## [0.47.1] - 2026-11-11

### Changed

- The quiet hours on the profile page are two drop-downs, From and To, in half-hour steps, in place of the browser's time pickers; a time saved earlier that is not a half hour (22:10) stays listed and chosen until you pick another. The time zone stands level with the two times, on a phone and on a desktop.
- The choices under "Shown as" on the profile page stand closer together: the rows touch, each still a full touch target on a phone.
- A field that shows an error wears it: a host form's field with an error, and a name marked invalid (a folder's, a knight's, a group's, a preset's), take a red border and focus ring.
- Fixed: a drop-down lost its look (the chevron fell under the control) once a page with the selection bar had loaded, because both styles were installed under one id.

## [0.47.0] - 2026-11-11

### Added

- Hidden and archived: a Select button (or holding a row) chooses several rows of one section and handles them together. Hidden rooms are unhidden, dispatch threads dismissed, archived knights and groups restored or deleted for good, each with an Undo notice where the action can be undone. A knight is chosen with its temp knights; the delete question names the items (eight, then "and N more"), says how many temp knights go with them, and carries the count on its button. Chips filter a long section by 7 or 30 days without activity before "Select all in section". A run shows its progress, goes on after a refusal, and then names each row the server refused with its reason. Archived rows now show the knight's own picture and when it was last active; `GET api/archive` entries carry `lastActive`.
- Overview: stored workspaces and outside AI client conversations are short rows (name; last active, size and archives; a badge while a turn runs) with Start over, Delete and Transcript in the row's ⋯ menu, instead of cards about 225 px tall. Each section folds, says what it holds beside its heading, and keeps its fold on the device; the knights, outside conversations and party channels start folded. Select (or holding a row) chooses workspaces or outside conversations, with the same 7 and 30 day chips, and starts them over or deletes them for good after a question that names them and their total size.
- A person can design their own knight on the profile page, with the creator the knights use ("Your knight": Design my knight, Change look, Remove). The chat home's own picture, the person's own messages (beside the first of each group, at the right), their notes, the "seen by" faces and the profile's account head draw it, and so does everyone else past the gate. A person without a knight keeps their account picture, then their initials. The profile shows the card on hosts that serve the rooms pane.
- New routes: `PUT` and `DELETE api/profile/character`, and `GET api/people/<principal>/character` (another person's only past the gate, like their picture). `GET api/profile` and the socket's `ready` frame carry the person's own knight as `character`. The knights are kept in a new table, `web_person_characters`.

### Changed

- On the chat home an idle agent rests with its eyes closed instead of blinking, so a list of idle figures no longer blinks all at the same moment. The kit adds a `resting` expression (a calm closed-eyed face; `STATE_EXPRESSION` is unchanged), `characters.css` never blinks it, and every other figure's blink is now offset by its `--phase`, so neighbours blink at different moments. The chat home's per-figure phase has a finer step, so two rooms rarely share one.
- `typebox` is pinned at 1.4.6 (was 1.3.37), here and in the projects `roundtable init` generates, which carry the same pin.
- Home (the coordinator's room) can be pinned by hand: its room menu offers Pin and Unpin (and Move up and down once pinned), still no folder or Hide. A pinned Home sits among the pins in the owner's order, in the dock, the pins row and the room drawer; unpinned it stays the first row of the All list.

### Fixed

- The person's picture on the chat home now opens a menu (their name, Profile, Settings, light or dark, Log out) instead of a link that did nothing on hosts that do not serve the profile pane. The Profile entry and the Profile tile of the features grid show only where the host serves the profile pane.
- The chat home no longer has the collapsed "Hidden · Archived" row; the features grid's "Hidden and archived" tile is the way to that page.

## [0.46.0] - 2026-11-10

### Added

- The chat home's knights move by part. A pin and a room row turn the head and sweep the held item with what the agent does: a glance now and then at rest, a ponder while thinking, a nod with the item's sweep while working, a cocked head and a raised item while a card waits, a nod and a flourish when a turn is done, a shake and a dropped item on an error, and a dozing head when it is sleepy; a new message perks the head up and hops the item. Rows at rest stay still inside and only breathe, a group's members each move their parts with the group's state, and reduced motion stops all of it.
- The accent badge's disc and ring stay still now: only the figure breathes, pops and squashes on them. A figure no longer sways as a whole while its agent works, and a pin you hold to move is no longer squashed.
- `pi-roundtable/characters` groups the head's parts (`head`, `hat`, `eyes-brows`, `mouth`, `fx`, `acc`) in one `<g class="hd" data-part="headset">`, and the hair behind the head carries class `hd` too, so a stylesheet can turn the head as one piece; the pixels of a figure do not change. `PIVOTS.neck` (`50px 76px`) is the pivot to turn it about, and `PIVOTS` is exported.
- The pins in the phone home's dock, with no room open, are drawn at 80 px as designed (they were 56 px by mistake), and the dock gives each one the room.

### Changed

- On a phone or tablet, the room drawer of a host with the chat home is laid out like the home: the folder tabs (open on the tab the home last had), the home's rows with the preview, time and unread counts, other folders' unread rooms, the pinned rooms in a dock at the bottom, and a bar with Home, the search and the add menu. The open room's dispatch threads head the list, so another thread of the room is one swipe and one tap away. A swipe left over a row closes the drawer and never turns Yolo on. The "Waiting for you" section and dropping a room into a folder are gone from this drawer; the room header's waiting button and the hold menu do both. Hosts that keep the rooms page and desktop widths keep today's drawer.
- The chat home's folder tabs scroll sideways on a phone again instead of wrapping onto a second line.

## [0.45.2] - 2026-11-10

### Changed

- Every agent picture in the app is one accent badge: the figure stands free on a soft disc of the agent's accent, ringed in it, in the chat list, the pins, the side list, a room's header, the messages and everywhere else. The accent is lifted to 3:1 on the page, so a dark palette such as sable stays visible at night.
- The Camelot look no longer draws the gold disc or the heraldic shield around a figure on the page; `useCharacterStyle()` loses `frame` and `frameOf` is gone. `RoomPicture` and `CharacterStack` lose `bare`, and `PageCharacter` no longer takes `bare`; `Character` gains `badge`.

### Fixed

- A pin on the chat home moves among the pins again: a hold (or a mouse drag) lifts it, the other pins make room across the grid or along the phone's dock, and letting go over a place puts it there; letting go in place still opens its menu.

## [0.45.1] - 2026-11-10

### Changed

- The chat home no longer pins Home (the coordinator's room) in the dock or on top: it is the first row of the All list, whatever spoke last, and its unread shows among the other unread under a folder tab. The pins are only the rooms the owner pinned.

### Fixed

- A group's stacked figures no longer draw over the chat home's bottom bar as the list scrolls under it.

## [0.45.0] - 2026-11-10

### Added

- The web console can open on a chat list: set `appearance.home: "chats"` and the app opens on the pinned rooms as big figures, folder chips that filter one list of the other rooms by latest activity, and one row for the hidden and archived rooms. The tab bar and the rail are gone; a grid button opens every other pane, a back bar leads home, and from 1024 px the home is a 380 px column beside the open room. The default `"rooms"` keeps the arranged room list.
- Rooms can be hidden (`PUT api/rooms/<key>/hidden`, owner only, shared by every owner): a hidden room keeps answering, running schedules and pushing and leaves only the home and the switcher. `GET api/rooms` and the layout answers carry `hidden`; the migration `web-room-hidden` adds its table.
- The agent team reads where its agents and groups are through the place providers: an agent's keys, who owns a key, the routing table, a group's seats and log names, a message the outbox replays, and the agent server's claim of a space. A provider that keeps its places in `agent_places` (a chat network the core has never heard of) now gets its places as keys, owners, routes and reply targets with no change to the core. Every key a Discord team has stays what it was, so sessions, schedules and held actions carry over. A row of a surface no provider serves on the host is ignored, which replaces the old "no Discord channels" switch.
- `AgentTeam.placesOf(name)`, `AgentTeam.teamId`, `AgentDirectory.placeOwner(key)` and the `places` of the `TeamStatus` views (`TeamPlace`) are new, all optional on their interfaces. `roomsOf` lists every place, the stored ones first.
- `Agent.channelId`, `AgentGroup.channelId`, `AgentSeed.channelId`, `AgentDirectory.agentByChannel` and `groupByChannel`, `AgentTeam.guildId` and `discordGuild`, and the `channelId` of the `TeamStatus` views are deprecated and removed in 1.0; read `placesOf` and `placeOwner`. The team still keeps them up to date.
- The web console reads the team's `places` for its channel links and its `teamId` for the team's name.
- The stand-in Discord of `testHost` contributes Discord's place provider when the test host has an agent guild, as the built-in plugin does. A plugin that replaces `DISCORD` with a Discord of its own, in a host with an agent guild, must contribute that provider too: `discordPlaceProvider` from `pi-roundtable/discord`, given the `guild`, the `connection` and a `logger` (`DiscordPlaceProviderOptions`), is the built-in one, with the keys, group seats and log names Discord's teams have always had, so contribute it with `places`. A host with an agent guild and a Discord that has no such provider now refuses to start, naming it, instead of leaving the agents unanswered.
- A key of a surface no provider serves is no room: a message kept for one is dropped on the next start without a model turn, as before, and a group seat whose home is such a key posts there.

### Changed

- `pi-better-show` is pinned to 0.5.0. An interactive block (`options`, `suggest`, `form`, `checklist`, `review`) now has an "Other comments" box: the web app sends its text as the reserved field `pi-note`, keeps it in the block's recorded answer, and the owner's message to the agent ends with `Other comments: …`.
- On Discord and LINE, a block read as text now says other comments are welcome (for example "Reply with a number. Other comments are welcome.").

## [0.44.1] - 2026-11-09

### Added

- An SVG that an agent attaches, or that a review block names as `image: file:<id>`, now shows inline in the web app, including its CSS and SMIL animation. It is served as `image/svg+xml` under a sandbox with no script, and opening its address directly downloads it instead of showing it as a page.

## [0.44.0] - 2026-11-09

- Release in lockstep with pi-roundtable 0.44.0 (agent places storage, every oversized file split, worker worktree race fixed); no package-specific behavior changes.

## [0.43.0] - 2026-11-09

### Added

- `team.id` gives the team the id its rows are stored under, independent of `discord.guild` (default the guild's id, else `local`), and `team.formerIds` lists the ids it was stored under before: their rows move to the team's id at every boot, and a team without Discord channels loses the channel ids they carried. `AgentTeam.discordGuild` names the guild the team's channels live in, which the web console links by.

### Fixed

- A device that was refused an answer as `answered` no longer keeps its own lock on the block: the server's record decides, so when the first device's send fails and the row comes back without the answer, the page opens the block again too (0.42.0 said so, but only the server half was in).

## [0.42.0] - 2026-11-08

### Added

- A queued message that carries the answer to a block cannot be edited, as its block would keep showing the old pick: `edit_queued` is refused with the new code `answer_locked`, `RoomMessage.answer` marks such a message, and the page offers only Cancel for it (the ↑ shortcut skips it). Cancelling still opens the block again.
- The migration `web-room-block-answers-message-index` adds the `(message_id)` index to `web_room_block_answers`, so deleting a message no longer scans the table; databases already on 0.40.0 get it too.
- When sending an answer fails and the block opens again, every device is shown the reply without the answer, so a device that was refused as `answered` opens the block too.

## [0.41.0] - 2026-11-08

### Added

- A Webhooks page (`#/webhooks`, under More) lists every knight's live incoming webhooks in one place, grouped by knight with its avatar: who made each, when, its last use and its expiry or one post. It revokes one with a confirm, makes one for a permanent knight picked with the shared picker (the URL shown once), and a knight's name opens its Edit knight sheet on the More tab. The new owner route `GET api/webhooks` answers `{ webhooks: [{ agent, agentDisplayName, id, name, createdBy, created, lastUsed, expiresAt, once }] }`, by knight and then age, never a token or hash, sweeping expired ones as the per-knight list does. The row and the form are the same components the knight's sheet shows.
- The pane is named `webhooks` and is in the default owner panes. A host with an explicit `panes` list adds `webhooks` itself, as with `presets`; it needs `rooms`, and a member is never served it.

## [0.40.0] - 2026-11-08

### Added

- The owner answers the interactive blocks of an agent's reply in the app. `options`, `suggest`, `form`, `checklist` and `review` are drawn by their elements and `AppSurface.blocks` lists them, so the model is told how to write each (`APP_FORMATTING` says to use `ask_user` when the turn must go on with the answer now, a block when the reply can end, and never `options` for several answers) and that the answer arrives as the owner's next message. An answer is sent as that message, by the path a typed one takes: it steers into a running turn, waits its turn or starts one, and the owner's bubble shows exactly the text the agent reads (`encodeAnswer`).
- A block takes one answer. The new socket frame `block_answer` (`{type, id, room, message, block, answer: {kind, fields}}`; `accepted` answers it, `block_refused` refuses it with `code` and `reason`) finds the block again in the stored reply, checks the answer with `validateAnswer` and the block's own title, records `(room, message, block)` in the new table `web_room_block_answers` before anything is sent, and gives the record up when sending fails or the owner cancels the queued answer, so the block opens again. A second answer, from a second tap or device, is refused as `answered` with what answered the block. Only an owner answers, only a stored agent reply of the room's current conversation in a room that takes messages (not a thread, an earlier conversation, an agent-to-agent card, a note, a live or pending row), and never text that starts with `!` or `/`. (The ask_user card keeps its own `answer` frame.)
- `RoomMessage.answers` (`{block, fields}[]`) carries the lock to history, live updates and the owner's other devices.
- On the page a block sends nothing until the server has it: it shows "Sending…" and goes inert, then locks with what was sent; a refusal opens it again with the reason. A block that takes several values (`form` with a `multi` question, `checklist`, `review` with `pick`) sends only on its Send button, after a step that shows the exact text that goes; any other block shows that step when the text carries a value the owner was not shown (a choice value that differs from its label). Where a block cannot be answered it is drawn disabled, or locked with its answer. A review item's `image` loads only from a `file:<id>` of the app's file route; its `page` shows as a pointer to open it on the computer.

### Changed

- `pi-better-show` is pinned to 0.3.0. `APP_MIGRATIONS` moved to `app/migrations.ts` (still exported from `app/app.ts`), and the prompt-card types to `prompt-types.ts` (still exported from `api-types.ts`).

## [0.39.1] - 2026-11-08

- Release in lockstep with pi-roundtable 0.39.1 (the coding plugin reads its stored worker limit at start, so `Roundtable.check()` passes with `settingsInDatabase`); no package-specific behavior changes.

## [0.39.0] - 2026-11-08

### Added

- The plugin provides `ROOM_LAYOUT` with its rooms pane, so agents place rooms in the room list's folders: `agent_create` and `group_create` take `group`, `agent_list` shows the folders and pins, and `room_arrange` sorts rooms into folders. The writes run under the layout's lock and every open page updates.
- Incoming webhooks for the knights' rooms: a JSON `POST <mount>/hooks/<id>/<token>` (Discord's `{ content, username }`, or any JSON as a fenced block) shows in a permanent knight's room as an `integration` message and starts its report turn, as a Discord webhook's post did. The owner makes and revokes them in the knight's sheet (**More** › **Webhooks**) or through `api/agents/<name>/webhooks`, and a knight with the tools `webhook_create`, `webhook_list` and `webhook_revoke`, for its own room only. Only the token's SHA-256 is stored and the URL is shown once; posts are limited to 16 KB and 30 a minute, a webhook may expire (at most 7 days) or be good for one post, and every refusal of the URL itself is the same 404. The option `webhookOrigin` sets the origin of the URL when it is not `origin`. New table `web_webhooks` (migration `web-webhooks`); the package now depends on `typebox`, pinned.

## [0.38.1] - 2026-11-08

### Fixed

- A quote in one's own bubble reads again: it took the page's muted grey on the accent (1.2 to 1.6:1, worst in the Camelot look by night) and now keeps the bubble's text with a rule beside it, while its fill and inline code's go darker by day and lighter by night, away from the text (7.1 to 11.2:1 in both looks and schemes).

## [0.38.0] - 2026-11-08

### Added

- A message in the app draws display blocks: a fence of the kind `cards`, `table`, `steps`, `stats`, `mindmap`, `mermaid` or `diff`, or a GitHub alert, becomes a panel instead of a code block, with the `pbs-*` elements of `pi-better-show` (a dependency, pinned exactly). The elements load as a lazy `chunk-blocks-*` that the worker precaches, so history draws offline; a message without a block never loads it. A block that does not parse, one that is not closed yet while a turn streams, and the interactive kinds (`options`, `form`, `suggest`, `checklist`, `review`, answered by typing in this release) stay code blocks, the first with the reason under it. Colors follow the console's light, dark and Camelot schemes, and a theme change redraws.
- `AppSurface.blocks` declares those kinds (a host's room, through `AppSurface.support`, draws none and its turns are not told to write them), so the host sends a reply whole and never cuts a fence; `APP_FORMATTING` tells the model how to write each kind.
- `GET api/diagram?scheme=light|dark&s=<base64url source>` draws a Mermaid diagram as an SVG image for `pbs-diagram`. Any admitted viewer may read it (tier `V`). A source over 8 KB is refused (413), one that cannot be drawn, or takes longer than 3 seconds, answers 422, and the last 200 verdicts are kept, a refusal included; one that took too long is tried again after ten minutes, since a loaded host may be why. The drawing runs in a worker thread, one at a time, so a heavy diagram never holds the console's event loop; more than five waiting answer 503. The answer carries `image/svg+xml`, `X-Content-Type-Options: nosniff`, an immutable private cache and its own Content-Security-Policy `default-src 'none'; style-src 'unsafe-inline'`; the page shows it only as an `<img>`, which runs no script. The page's Content-Security-Policy does not change.

## [0.37.1] - 2026-11-07

### Fixed

- An archived temp knight's or a dismissed thread's unread count no longer stays in the tab title and the tab dot until a reload: a room that leaves the room list takes its count with it, and a restored room brings the server's count back. A host room, which is never in the list, keeps its count; a finished helper that is still listed keeps its count until read.

## [0.37.0] - 2026-11-06

### Added

- `GET api/presets` answers `{ presets, max }` for owners: every active knight's presets, each with its `agent`, `sharedWith` and `recruits` (per recruiting knight, its `active` and `archived` temp knights and the `last` time one was made).
- `POST api/agents/<name>/presets/<preset>/transfer` with `{ to }` gives the preset to another knight and answers `{ preset }` as moved; a refusal of the team, such as a name the other knight already has, is a 400 in its words.
- A Presets page (`#/presets`, the new `presets` pane, listed on the More page) shows every knight's temp-knight presets, grouped by the knight each belongs to: a row per preset with its name, display name, skill count, whom it is available to (only its knight, all knights, or how many) and how often it was recruited and by how many knights. A search field and a knight filter narrow the list. A row opens the same preset sheet as the Edit knight sheet; "New preset" first asks which knight it belongs to. With no presets, or on a host without temp knights, the page says so. `presets` is in the default owner panes and needs `rooms`; a host that lists its panes adds it by hand.
- The preset sheet, wherever it opens, has a "Recruited by" section (each knight that made temp knights from the preset, with how many are active and archived) and, for a knight's own preset, "Transfer to…", which picks the knight to give it to and asks before moving it.

### Changed

- The Edit knight sheet is tabs under its header, which stay in view: Profile (the picture, notifications and the knight's fields), Skills, Presets (on a host with temp knights, for a knight that is not one), Look and More (the prompt's history and Archive). The arrow keys, Home and End move among them. The sheet opens on the tab shown last in the session, for any knight; `openAgentSheet` takes `tab: "profile" | "skills" | "presets" | "look" | "more"`, and `look` and `skills` still open theirs. An unsaved edit of the fields survives a change of tab, and the creator and the presets load only when their tab is first shown. The notes page's kinds use the same tab bar.
- The skill picker, on the Edit knight sheet and in the preset editor, shows the carried skills on top as chips that remove them, with the count and the built-in ones as one "N built in" chip that stays. Below, a search over names and descriptions, the skill groups as filter chips and a "Show carried" chip; the list shows the skills not carried, one line each with its description cut to the line (a tap shows it whole), and an add or remove button. It shows 8 rows with "Show all ({count})" when nothing is searched. A group picked as the filter shows its switch, which applies or removes the group as before.
- A room row or folder lifted by a long press wiggles while the finger rests on it, stops while it moves, and buzzes once where the phone can; with reduced motion it only lifts. The first 16 px of travel move it at 0.3× and it catches up with the finger by 48 px, so a resting finger no longer looks like it drags. The row's own list no longer shows the yellow dashed frame at lift; another list the row is taken into fills quietly instead of drawing a frame.

## [0.36.0] - 2026-11-06

### Fixed

- A system line in a room, such as a yolo approval quoting a whole command, wraps inside the room instead of widening it; the widened room scrolled sideways and kept the drawer's swipe from opening.

### Added

- Owner-only routes for a knight's temp-knight presets: `GET api/agents/<name>/presets` answers `{ presets, max }`, `PUT api/agents/<name>/presets/<preset>` saves one whole from `{ displayName, prompt, skills?, character?, model?, thinking? }` and answers `{ preset, replaced }`, and `DELETE` of the same path answers 204, or 404 when there is no such preset. A refusal by the team, such as an unknown skill or a 21st preset, is a 400 in its words. The session carries `helpers: true` when the host makes temp knights, and a temp knight's room and profile carry `helper.preset`, the preset it was made from.
- The Edit knight sheet has a "Temp knight presets ({count}/{max})" card under Skills: a row per preset with its name, display name, skill count and the first line of its prompt. A tap opens the preset in a sheet over the knight's, to change and save it whole; "New preset" makes one, and Delete preset asks first. A preset's name is fixed once saved, a refusal shows in the sheet, and a toast says it was created, saved or deleted. The card is left out for a temp knight and on a host without temp knights, and loads only when the sheet opens.
- A temp knight's row, on the rooms page and in the drawer, names the preset it was recruited from: "Recruited from writer", and `<agent>/<name>` for a preset another knight shared.
- Sharing a preset: `GET api/agents/<name>/presets` also answers `shared`, the presets other knights share with this one, each with its `agent`, and each preset carries `sharedWith` (`"all"` or a list of knights; absent for none). The `PUT` takes `sharedWith`: `"all"`, a list of knights, or `null` for none; left out, a replaced preset keeps its sharing. The preset editor has "Available to": Only {knight}, All knights, or Chosen knights, picked from the active knights with the same picker a group's members are picked with. The presets card lists the presets shared with the knight below its own, read-only and marked "Shared by {knight}"; one opens in a view of the preset that offers "Open in {knight}".
- "Save as preset" on the presets card opens a new preset filled in from the knight: its display name, prompt, look, model, thinking level and the skills it carries, the built-in ones aside; the person names it, and it belongs to this knight. "Create a knight from this" in a preset opens the new-knight form filled in from the preset, its skills included; the person names the knight. Both are copies, not links.

### Changed

- The new-knight form, the Edit knight sheet and the preset editor share one set of fields: name, prompt with full screen (and History on the sheet), model and thinking level. The model is one select grouped by provider everywhere, where the sheet showed a chip per model, so a host with many models still shows one line; the new-knight form gains the thinking level. The skill switches and skill groups are one list too: the sheet still saves each switch as it is flipped, the preset editor keeps them in its draft.

## [0.35.0] - 2026-11-06

### Added

- The room drawer shows a room's dispatch threads and temp knights: a row that has any carries a toggle with their count, which opens the rooms page's own thread list under it. The open room starts open and the choice is kept per room on the device; a tap on a thread or temp knight goes there and closes the drawer, and a thread card's swipe is its own, apart from the row's swipe to read and the drawer's swipe to close.
- A temp knight's row marks its room read when swiped right, on the rooms page and in the drawer, the way a room's row does, finished or not; only its own room is marked, not its knight's.
- Swiping a room's row left on the rooms page turns its modes, one step a swipe: none, yolo, yolo and long-running, none again (long-running alone goes to none). It is the same short pull that springs back as the read swipe, mirrored, and shows the modes it turns to. Yolo by swipe asks nothing; one notice names the new modes with an Undo that puts the old ones back. The badges change at once and come back if the server refuses. Read-only rooms, arrange mode, thread cards, temp knights' rows and the drawer are left as they were; the room menu's mode items stay, and still ask before yolo.

### Changed

- Home at the foot of the room drawer goes to the room list, the level above the rooms, instead of the home room; it is there in every room, with or without a home room.
- Swiping a row right to mark it read is a short pull that springs back, not a slide that looks like the row is leaving: the row follows half the finger's way and stops at 80 px, the check turns green and grows a little once letting go will mark it read (56 px of travel, or a flick), and it disarms if pulled back. On release the row springs back in 180 ms (at once with reduced motion) and the Read mark fades as it does. A thread card's swipe to clear still slides out.

## [0.34.0] - 2026-11-04

- Release in lockstep with pi-roundtable 0.34.0 (an agent's shell gets no host secret by default, GH_TOKEN included); peer range `>=0.34.0 <0.35.0`, no package-specific behavior changes.

## [0.33.0] - 2026-11-04

- Release in lockstep with pi-roundtable 0.33.0 (the agents' shell gets a whitelisted environment, secret reads and docker run/exec are held even in yolo, and tool output masks secrets); peer range `>=0.33.0 <0.34.0`, no package-specific behavior changes.

## [0.32.1] - 2026-11-04

### Added

- A message reads as Discord writes it: a line that starts with `-# ` is subtext, a small quiet line (a change report's closing note, for one), and a single line break inside a paragraph stays a line break. Code keeps `-# ` as written.
- The room drawer on a phone has a Home button at its foot that stays in place while the rooms scroll. A tap closes the drawer and opens the home room, the way a row does. Inside the home room it is marked current and only closes the drawer; with no home room there is no button.

### Changed

- Marking rooms read clears their unread counts at once, before the server answers, for every way to it: a row's swipe right, the room menu's "Mark as read", and "Mark all as read" on the page or a folder. A swiped row's badge is gone in the same frame the finger lets go. A refusal puts back the counts it cleared, except where a newer message has counted a room up meanwhile, and says why; Undo works as before.

### Fixed

- A test of a folder's "Mark all as read" waited a fixed time for the folder's menu and could find it not yet drawn on a slow machine; it now waits for the menu to appear.
- The main prompts page words the shared prompt's description in zh-TW again: the catalog keyed it by an older wording than the core registers, so it showed in English. A test now checks every label and description the core registers against the catalog.
- Settings lists the devices that get push without a list indent, each name centred on its Remove button.

## [0.32.0] - 2026-11-03

- Release in lockstep with pi-roundtable 0.32.0 (plugins hear member joins and manage member roles on Discord); no package-specific behavior changes.

## [0.31.8] - 2026-11-03

### Fixed

- The room drawer no longer flickers when a finger lets it go: the finger's place was cleared before the drawer's new state was drawn, so for one frame the panel jumped shut and then slid out again (or, closing, jumped open). The place is now cleared in the same frame as the new state, after every lift, and the panel slides on from where the finger left it.

## [0.31.7] - 2026-11-02

### Added

- A room's row marks the room read when it is swiped right with a finger, on the rooms page (arrange mode and Home included) and in the room drawer. The row follows the finger over a quiet "Read" mark and springs back; let go past 40 % of its width, or flicked, it marks the room read as "Mark all as read" does, with one notice and its Undo. A row with nothing unread only gives a little. A hold still opens the menu or lifts the row, a swipe on a thread card under the row stays the card's, and the drawer does not move with a row's swipe.
- The room menu has "Mark as read" while the room has unread messages: the way to the same action for a keyboard or a screen reader. The swipe's mark is hidden from screen readers.

### Changed

- The swipe a thread card clears itself with and the room row's swipe are one shared module, `lib/row-swipe.ts`: how a swipe is told from a scroll, a tap and a hold, the screen-edge guard, the flick, the threshold, the give of a row that cannot act, and less motion. A thread card behaves as before.

### Fixed

- A menu row that is a button or a link hovers in the quiet `--surface-3` fill with its own text colour wherever it is used, with 12 px on each side. A row of the prompt history sheet and of the files pane wrote only `menu-item`, so it took the base button's accent fill on hover, with light text on yellow, and its text sat 4 px from the fill's edge. The shared rule replaces the long-press menu's own hover, and `--surface-3` stands apart from a sheet's `--raised` background, which `--surface-2` all but matched. The button hover test now counts a hover scoped under another element only for the uses in that scope, which is how it missed these rows.
- The message box shows no scrollbar until its text passes its tallest height. Its height was set from `scrollHeight`, a whole number of pixels, while its padding is not, so a box could stand a fraction of a pixel short of one line of text, and a desktop browser that always draws scrollbars drew one beside it.

## [0.31.6] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.6 (channel context reads a peer bot's message up to `peerMessageChars`, default 4000); no package-specific behavior changes.

## [0.31.5] - 2026-11-02

### Added

- `RoomView.helper.origin`: the room a temp knight was made from, when that is a room of the app (a group's room when a member made it during the group's round). The cards a temp knight asks now show in that room, where its answer goes too, instead of in its knight's own room.

### Fixed

- An answered thread card vanished from the room above at once when the thread held more than a page of messages after it: the thread's trimming took it. It now stays until that room says something newer, as other carried cards do.
- The chat's "cards waiting" chip showed while every waiting card was in view, the first time a page opened a room's chat: the log's full version replaces the first one's card slots, and the chip kept watching the slots taken out of the page. It now watches the slot that stands.
- A room's cards could stand out of place after a reload, which hears the open cards after the ended ones the history brings: a room's views now take its cards in the order they opened.

## [0.31.4] - 2026-11-02

### Fixed

- A card asked in a dispatch thread (or a temp knight's room) did not show in the room the thread hangs under: neither the council's animated scene nor its chat mode showed it, only the waiting count in the top bar. Each view of a room now shows the cards of the rooms under it while they wait, and once answered until the room says something newer, under a "From <thread>" link to where it was asked; the record stays in the thread. The chat's "cards waiting" chip counts them too. The room list's per-room counts are unchanged, so no card is counted twice.

### Changed

- One rule for a room's cards (`web/lib/room-surface.ts`, `roomCards`) and one way to draw each (`RoomCardBody`) serve the chat, the scene's dialogue box and the waiting chip, which each filtered the cards themselves before. A test holds both council views, in the group's room and on the round table, to the same parts: messages, own cards, carried cards and the composer.

## [0.31.3] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.3; no package-specific behavior changes.

## [0.31.2] - 2026-11-02

- Release in lockstep with pi-roundtable 0.31.2; no package-specific behavior changes.

## [0.31.1] - 2026-11-01

### Fixed

- The animated scene's dialogue box named the owner as the one working: under the owner's line, its progress strip read "<owner> is working…" while a member ran tools. It now names the round's member, else the turn's agent, else the room's agent.
- In the animated scene the progress strip no longer takes the dialogue box's room: it folds to one line (who works and how many tools ran) that a tap opens to the tool calls and the streamed words. Chat mode keeps the full strip.

## [0.31.0] - 2026-11-01

- Release in lockstep with pi-roundtable 0.31.0; no package-specific behavior changes.

## [0.30.4] - 2026-11-01

### Fixed

- On a phone, typing in the animated scene's dialogue box no longer hides the message box under the on-screen keyboard. The scene used to keep its share of the height while the keyboard was up, so a message of three or four lines pushed the box's last line, the caret and the send button below the visible area. While the message box has the focus on a narrow screen, the dialogue box takes what it holds (at least its usual share), the scene gives way down to a sliver, and past 30 % of the visible height the message box scrolls inside. The layout returns when the message box loses the focus.

## [0.30.3] - 2026-11-01

- 0.30.2 was tagged but never published: its release run stopped on lint (a hook's dependency suppression the change had dropped) before any package was published. 0.30.3 carries 0.30.2's changes.

## [0.30.2] - 2026-11-01

### Fixed

- The animated scene now reports reading, as the chat log does. A stored message counts as read once the dialogue box shows it while the page is visible; a line still waiting in the box's queue, a reply still streaming and an owner's message not yet sent do not count, and a line shown while the page is hidden is reported when the page shows again. The open Log sheet reports the newest message in its view. Before, nothing in the scene moved the read cursor, so unread counts and other people's read marks stayed where the chat log had left them.

## [0.30.1] - 2026-11-01

### Fixed

- In a host's room, a message that is `/clear` or `/new` whole is sent as an ordinary message to the host kind, as any other text is: it is no longer caught for a refusal notice, so a host kind whose own conversation takes that text can receive it. A host's room still has no command menu.
- A Pi extension command is offered in a knight's command menu only when the plugin that declared it also registers it (see the core changelog).

## [0.30.0] - 2026-11-01

### Added

- `/clear` in the message box of an agent's or group's room starts the room over, as the room menu's Start over does: nothing is posted, the same question comes up first ("Start over <name>?"), and the screen clears to the one start-over line, with the old messages open read-only from it as the archived conversation. `/new` does the same. The text must be the command whole (spaces around it and the case do not matter); `/clear now` or a `/clear` with files waiting is a message like any other. A host's room keeps its own conversation, so `/clear` there answers with a notice instead of being sent.
- Typing `/` at the start of the message box opens a small menu of commands above it, with a line on each (`/clear` is the first): ↑ and ↓ move, Enter runs the choice, Tab writes its name into the box, Esc closes it until the text changes, and a tap picks on a phone without closing its keyboard. Nothing acts while an input method composes. The menu and its styles are a lazy chunk. `Composer` takes a `commands` list (`SlashCommand`: name, aliases, one-line description, `run`), so a command to come is one more entry in `lib/room-commands.ts`.
- In a knight's room the same menu also lists the skills the knight carries (`/skill:<name>`, built-in ones included) and the Pi extension commands that plugins declared safe for chat (`chatCommands`, see the core changelog); none of the second kind is listed until a plugin declares it. Picking one writes its name and a space into the box for the arguments, and the message is sent as it is: Pi expands a skill and runs an extension command, and only the owner's message can start either. `GET api/rooms/<room>/commands` (`RoomCommandsView`) lists them; it is an owners-only room route (404 to anyone else), and a group, a thread or a read-only room has none. `AppApiOptions.chatCommands` and `skills.carried` feed it.
- The `?` shortcut list names `/clear`.
- Typing `@` at the start of a word in a council's message box (chat mode and the animated scene) opens a list of the council's members over the box, filtered as you type. The arrows move, Enter or Tab pick, Escape closes it, and a tap picks on a phone; it never acts while an input method is composing. A picked member goes in as `@<display name> `. A leading `@AI` still only toggles the agent and never opens the list. The list is a lazy chunk.

### Changed

- The round table and a group's room share one header (`CouncilHead`): the council's picture, its name with "Group" under it, the reset button where the scene has one, the scene/chat switch, the waiting cards and the room menu. The separate "Council: <name>" chip is gone, and the name no longer shows twice. On the round table the name is the council picker (`<name> ▾` opens the council sheet); in the room it still edits the group, and the room menu has "Edit this council", which opens the same sheet. The header is one row on a 390 px phone.
- The scene/chat switch shows an icon beside its words on a desktop and the icon alone on a narrow or touch screen; the words stay for a screen reader and as the tooltip.
- A tap or click on a knight in the animated scene now also puts `@<display name> ` into the room's message box, at the caret or after the text, and focuses the box, as a tap on a podium in the chat-mode strip does. The camera still turns to that knight and the page does not navigate. The camera still follows only a member's own lines.

## [0.29.2] - 2026-10-31

### Added

- The groups you pick a room from fold like Discord's categories: the owners' folders, and the headings Pinned, Ungrouped, Knights and Groups in the room list, and the same headings and folders in a phone's room drawer. Tap the heading (a chevron, `aria-expanded`) to fold it; a folded group shows how many rooms it holds. The fold is kept per device in `localStorage`, shared by the list and the drawer for the same folder, Pinned and Ungrouped. Home and the drawer's "Waiting for you" never fold.

### Changed

- A tap or Enter on a podium in the council's chat-mode strip mentions that knight in the council's message box instead of opening the knight's room: `@<name> ` goes in at the caret when the box is the one being typed in, and after the text when it is not, and the box takes the focus. The strip's podiums now have the knight's menu too (a long press, a right click or the Menu key), where "Private chat" opens the knight's own room. The animated scene is as it was: a tap turns the camera.
- A folded group keeps its open room under the heading, plus any room with a card waiting for an answer or messages unread, as a Discord category keeps the selected and the unread channels. A folded folder used to open in full while it held the open room; now only that room stays and the others fold away behind the folder's picture stack. Alt+↑/↓ step over the rooms a fold hides. A search (the drawer's field, the room palette) still finds rooms in a folded group.

### Fixed

- In the council's chat-mode strip the room header no longer cuts the figures off at the chin. The figures were drawn larger than the 120 px strip, so only mouths and bodies showed; the podiums now size to the strip (a podium at most 67 px wide, 46 px at the narrowest) and every head stands whole under the header, from two members to eight, at desktop and 390 px width. The strip is as high as before.

## [0.29.1] - 2026-10-31

### Added

- A message's files are one attachment block: a heading "Attachments (N)" in a bordered box unlike inline code, each file a full-width chip with its icon, name and size, on phones and desktops. Agent rooms, host rooms, notes and the round table's dialogue box all show it; a host room still says how many files were removed.
- "Download all" in the heading of a message with two or more files downloads them as one zip, from `GET api/files/zip?room=<room>&message=<id>`. The route answers the room and each file as the single file route does, so someone who may not read the room gets the same refusal. It packs only the files still kept, each under its own name (a repeated name becomes `name-2`, `name-3`), in `attachments-<YYYYMMDD-HHMM>.zip` (the message's UTC time), stored without compression, and refuses past 200 MB with a message to download the files one by one. The zip is named after when the message was sent on the host's clock (`attachments-20261031-2028.zip`); `OwnerAppOptions.timeZone` and `AppApiOptions.timeZone` carry the host's zone, UTC when absent.
- A bubble with files that is taller than about one screen opens with a paperclip line "N attachments", which scrolls to the block, smoothly unless the person asked for less motion.

### Changed

- A swipe right opens the room drawer from anywhere in the left half of the screen, the left edge included, over the header and empty space as well as over the messages. It was the messages only, and not within 32 px of either edge. The right edge stays the system's Back, and the drawer closes by a swipe left from anywhere but there.
- Host rooms have the drawer too: the swipe, and a tap on the room's picture in the header. The waiting-cards strip of a host room moved to its own file.
- A message of yours sent while a turn runs shows where it stands under it, live and after a reload: "Added to this turn" when the running turn took it, "Queued" while it waits for its own turn (the line goes when the turn starts), and "Cancelled" for one you cancelled, which stays in the room dimmed and never runs. A queued message's long-press or right-click menu offers its author Edit (a sheet with the text; the turn runs on the new text and the message shows as edited) and Cancel. Once the turn has started a notice says it is too late. `RoomMessage.delivery` carries the state (`steered` and `cancelled` are stored, in a new `delivery` column; `queued` is read from the host's queue and so does not outlive a restart); client frames `edit_queued` and `cancel_queued` (`room`, `message` id, `text`) answer with the changed message as an `edited` frame or a `refused` frame (`not_queued` when the turn has started, `forbidden` for another person's message). With a core that has no `ConversationPort.cancelQueued` and `editQueued`, both answer `not_queued`.
- Pressing ↑ in an empty message box opens Edit on your latest message in the room that still waits for its turn (not while an input method composes; Alt+↑ / Alt+↓ still switch rooms), and the `?` shortcut list names it.
- The round table's camera turns to a member by the same rule as the spotlight: only when their words show. A member who only thinks or works no longer takes it when the previous speaker's words finish; the camera stays on whoever spoke last until the next member's words start.

### Fixed

- jsonb columns are stored as JSON values: a room message's `files`, `picture` and `intercom`, an ended card's `frame` and `answer`, a host card, a notice's `open` and a session's actor were stored as JSON strings. Migrations (`web-room-messages-json-values`, `web-room-cards-json-values`, `web-host-cards-json-values`, `web-notices-json-values`, `web-sessions-json-values`) convert the rows stored that way; reads still take either.
- Buttons with a quiet look of their own no longer turn into unreadable text on the accent fill when hovered or, on a phone, after a tap: the "N earlier tools" chip, the character creator's tiles, the files pane's folder twist and image toggle, the host room's cards toggle and seen faces, and a knight's temp knights header now say what hover does to them. A test fails for any new button that sets its own fill or text colour without a hover rule.
- The character creator's styles load with the creator instead of with the page, which leaves room in what the page loads first.
- The room drawer opens on a phone. A swipe right in a room never reached the page in Chrome: the room had the default `touch-action`, so Chrome took a sideways drag for itself a few pixels in and cancelled the touch before the swipe was 24 px long. The room, its message list, the composer and the drawer's own list now allow only up-down panning and pinch zoom, which leaves sideways drags to the page. A swipe that starts in a sideways-scrolling code block or table, a field, a card's option row, a sheet over the page, or a scene that takes every touch is still not the room's.
- Two edits of a waiting message from two sockets reach the room's log in the order the host took them, so the room shows the text the turn runs.

## [0.29.0] - 2026-10-31

### Added

- Skill groups in the app. The Skills page has a "Skill groups" section that lists each group with its skills and creates, edits (name, description, skills picked from the catalog) and deletes a group after a confirmation. The Edit knight sheet's Skills section has a switch per group, the same switch as each skill's: it shows on when the knight carries all of the group, otherwise what it lacks. Switching it on, after a confirmation, switches on the group's skills the knight lacks through the same path as the per-skill switch; switching it off switches off the group's skills the knight carries, built-in ones excepted. Either names what changed. A knight carries skills, not groups. The routes are under `api/skill-groups/` (list, `PUT` to create or replace with `from` to rename, `DELETE`, `POST …/apply` with `on: false` to switch a group off, answering `added` and `removed`) and answer owners only; `AppApiOptions.skills.groups` takes the registry's `groups`, `setGroup` and `deleteGroup`.

### Changed

- A group's council has one view, `CouncilView`, that both the group room and the round table page show: the council chip and sheet, the Animation mode / Chat mode switch, Reset view in the scene, the waiting cards, the room menu, the mode and offline banners, and the scene or the chat with the room's composer (with its @AI/note switch where the room takes notes). The table page gains the waiting cards and the room menu; the room gains the council chip, seat menus in the scene, and a phone keyboard that closes after a send.
- The round table's dialogue box types a knight's words out whole before the scene moves on. A knight who starts thinking meanwhile shows its thinking on its seat while the camera and the box stay on the speaker; once the words stand, the box takes the next knight's words, or the camera turns to the knight still thinking and the box shows its progress under the last words. Lines said while one types wait and come in order, a tap still shows the whole line and moves on, and with reduced motion each line shows whole and the next follows at once. Both the 3D and the 2D table; the chat mode is unchanged.
- The mode is kept per council room (`roundtable-console:council-mode:<room>`) instead of a group room's "Table" toggle and the table page's per-device mode. The first read takes the room's old toggle (`rt-table-mode:<room>`, then removed), else the old device mode (`roundtable-console:table-mode`), else the scene.
- A temp knight made on Discord stays off the room list and the switcher until its room has a message or someone opens it from a link; `GET api/rooms/<key>` answers its view and lists it from then on. A card it waits on still shows. One made in the web app, or before its origin was kept, is listed as before.

### Removed

- The group room's "Table" toggle button and the table page's own header, mode switch and chat wrapper.

### Fixed

- A swipe in a round table close-up steps the way the finger moves: a swipe to the left brings in the podium on the right. It went the other way.
- A room's chat stops following its newest end the moment the person scrolls up, by wheel, finger, key or scrollbar. Scrolling up just a little from the end used to count as still at the end, so rows settling or a reply streaming in pulled the view back down, and it shook.

## [0.28.0] - 2026-10-31

### Added

- Connector management on the Connectors page, behind the optional `connectors.manage` port: a list with each connector's name, purpose, tool count and only the scheme and host of its URL, so a credential in the path or query never shows; an add form whose token is write-only (never returned or shown again); a purpose editor; and removal behind a confirmation. pi-roundtable-mcp's `CONNECTORS` fits the port.
- An "MCP authorizations" section behind the optional `mcpGrants` port: each bundle with its channels, allowed operations and recent audit entries; authorize a channel (an existing or new bundle, a channel from the host's list, the operations), rename and re-purpose, revoke behind a confirmation, and replace a bundle's URL. A new URL is shown once with a copy button. The host supplies the channels and the acting owner's Discord ID; pi-roundtable-mcp's `REMOTE_MCP` provides the rest.
- The routes are under `api/connectors/` and answer owners only. A port's rejection carrying `refusal: true` answers 400 with its message; any other is logged and answered 502 with a fixed message. The config's `connectorParts` names the sections served, and a section whose port is absent is hidden. The `connectors` pane may be served with `mcpGrants` alone.
- The fixture hosts serve in-memory connector and authorization ports.
- Rooms store and draw messages between agents as collapsible intercom cards (`RoomMessage.intercom`, migration `web-room-messages-intercom`).
- The table page switches between the animated scene and a chat view of the council, kept per device, with the draft carried over; a message sent from the table closes a phone's keyboard.
- Waiting cards show as a count in the top bar, the rail and a room's header; a press jumps to the card (or a list of them) and highlights it, and a chip in the room brings back a card scrolled out of view.
- Starting over clears the room on every page; the old messages open read-only as the archived conversation from the start-over line (`?archive=`, migration `web-room-messages-start-over`).
- "Select text" opens the message alone in a sheet where the phone's own partial selection works, with Copy all; a room's interface text is no longer selectable.
- A temp knight's mode banner says whose modes it follows and hides its switches.
- The Skills page deletes an agent-written skill after a confirm naming the knights that carry it (`DELETE api/skill-docs/<name>`, owner-only; built-in, linked and package skills are refused).
- A knight's menus have a Skills entry that opens the Edit knight sheet at its Skills section, whose title shows how many skills it carries.

### Changed

- Rooms no longer post the interim tool-trail line; the progress pane keeps the tools.
- The round table's dialogue box folds to one bar with a labelled collapse / expand button and gives the height back to the scene.
- A round-table seat is lit only while its words show, thinking until then, and a speaking figure's mouth moves in 3D and 2D (still under reduced motion).
- The council hint drops "Pick who sits."

### Fixed

- A link click reaches every `useRoute`, not only the first that listened. The Files page, kept mounted across folders since 0.26.2, no longer ignores taps on its folders when reached from another page (the phone's tab bar).
- The overview's Start over resets an agent's or group's web room, not its Discord channel's sessions.
- A room dragged within Ungrouped no longer makes the other rows move aside as if it could be placed among them; Ungrouped keeps its newest-first order, and a room dragged in from a pinned list or a folder lights it without a placement line.

## [0.27.1] - 2026-10-31

### Fixed

- A lazy style (`installStyle`) is installed once per document instead of once per page load, so a new document gets it again. A test suite that rendered a drop-down in an earlier document no longer leaves a later one without the style.

## [0.27.0] - 2026-10-31

### Added

- Temp knights in the owner app. A knight's temp knights (see the core changelog) hang under it in the room list, in the plain and the arranged list alike, each with a small face, its name and a state: a pulsing dot while it works, the card badge while it waits for you, and a dimmed "Ended" with the time once finished. They follow the knight's pin and folder and have no drag handle; the group of them is unfolded while one is at work and folded when all have ended, per device. `RoomView.helper` (`{ parent, parentName, finished? }`) marks them, on the agent view and the profile too; the round table, the council tick list, the group editor and the switcher leave them out, and their push is held back by default since their answers reach the knight's room (a card still pushes).
- **Clear finished temp knights** in the room list's menu, a folder's menu and a knight's menu, left out when nothing has ended. It archives at once, with no confirmation, through `POST api/rooms/archive-finished-helpers` (`{ rooms? }`, owner only), and the notice's Undo calls `POST api/rooms/restore-helpers` (`{ names }`) with exactly the names that were archived. A temp knight's own menu has **Archive this temp knight** the same way, and its room header reads "Temp knight · Made by <knight>" with a link to the knight. When a knight clears its own with `helper_end`, its room shows a line naming them with an Undo. The archive page lists each temp knight right after its knight.
- The round table is a council. The owners' table shows one agent group with its members (2 to 8) at the podiums and the group's room in the dialogue box, so a message sent there starts a round under the group's rules; there is no second store. A header chip (**Council: <name> ▾**) opens the council sheet: the saved councils (the groups), a tick list of the knights with a counter (**3 of 8 picked**; the ninth tick is refused), **Done** to save the ticks into the council on the table in place, and **Save as a new council** to make another group (which opens its Discord channel like every group). `#/table/<group>` is the council; without an address the table shows the council this device chose last, or the first group. With no group yet the table says *No council yet* and the sheet starts from the knights that were not muted. `FIXTURE_COUNCIL` sizes the fixture's group.
- A seat's menu (long press, right click, Menu key) has **Private chat** and **Remove from the council** (it saves the group without the knight; the last two members cannot be removed, the council is offered for archiving).
- Turn-taking in a group round. A `round` frame (and `RoomView.round` for a page that opens mid-round) tells who speaks, who is next, who has spoken, the reply count out of 8 and how the round ended. An **order strip** on top of the group's dialogue box shows the faces in that order (spoken dimmed with a check, the speaker larger, next numbered) with a chip (*Reply 3 of 8*, *Limit reached*, *Round stopped*), and says when your message waits for the next round; while it runs the seats wear the same check or ① to ⑧ before their names (`TableHandle.setMark`), the seat the round names speaks, and the camera turns to the speaker as its turn starts. The same strip is in a group room's table view.
- A hosted table (a member or an admin) has an **All rooms** button in the header that opens the room list.

### Changed

- The core peer range moves to `>=0.27.0 <0.28.0`.
- Stop in a group room ends the whole round (see the core changelog), and its button reads **Stop the round**.
- A group holds 2 to 8 members (it was 2 to 6), on the web and on Discord. A round still holds at most 8 replies.
- A tap on a seat turns the camera to that knight and no longer opens the knight's room; the address stays as it was. Hold the seat for the private chat.
- Mute only stops push. It no longer takes a knight off the table: who sits is the council's members. Owners who used mute to thin out the table see their first group, or the empty state, after this change.
- The table seats at most 8 and never shows a "+N" podium, on the owners' table and on a hosted one (the hosted table seats the 8 newest rooms; the rest are in the room list).
- The owners' table no longer seats host rooms (a support desk's tickets, say); they are in the room list and the notices. A hosted table is unchanged otherwise.

### Removed

- The **Who's at the table** sheet and the seat menu's **Leave the table**.

### Fixed

- `pi-roundtable-web`: the owner app's small visual faults from the 0.26.2 pass. A popover opened near the window's right edge (the ⋯ menu on a finished thread card) is placed by its own width and keeps the edge's 8px margin, where it used to be measured while squeezed against the edge and sat about 4px from it. A thread card's time moved to its status row, so a long title keeps the whole row above it and no longer truncates beside "1 minute ago" on a phone. A thread named inside a message (the "Started …" line a dispatch posts) is a plain inline link again: it had taken the thread card's block layout, which cut the sentence into fragments in the round table's dialogue box; the box also keeps the newest words of a long line in view while it is typed out, until the person scrolls up. At phone widths every text input, textarea and select is 16px or larger, including the controls inside a label and the full-screen prompt and SKILL.md editor, so iOS no longer zooms in on focus; a test reads the page's styles and fails on any rule that sets a text control smaller.

## [0.26.3] - 2026-10-30

### Added

- **Mark all as read.** The room list's menu and each folder's menu have **Mark all as read**, left out when nothing in its scope is unread (a folder's scope is its rooms and the threads under them). It sets the person's read cursor to the newest message in every room they may read, agent, group, thread and host rooms, in one call: `POST api/rooms/read-all` with `{ "rooms": [...] }` (at most 500; left out, every room the list shows), owners only, with rooms the person may not read passed over. The unread badges, the tab title's count and the tab icon's dot clear at once, the person's other pages and devices hear of it through the `read` frames a single read sends and a `changed` frame, and a notice offers Undo for five seconds: `{ "restore": [...] }` to the same route puts each cursor back unless the person has read on since. Nothing asks first
- **Clear all finished threads.** The same two menus have **Clear all finished threads**, which hides every finished dispatch thread under every room of the list, or under the folder's rooms, in one call: `POST api/rooms/dismiss-finished-threads` with `{ "rooms": [...] }`, owners only, open threads never touched. The answer names the threads cleared by room, and the notice's Undo puts exactly those back through `undismiss-threads`
- Keyboard shortcuts in the owner app. Alt+↑ / Alt+↓ (Option on a Mac) go to the previous or next room in the order the room list shows (folders respected, a folded folder skipped unless it holds the open room, threads after their room, no wrapping), and Alt+Shift+↑ / Alt+Shift+↓ to the previous or next room with unread messages. Switching uses the router as a click does and scrolls the open room's row into view; it works on a page with no list too. In a text field the arrows act only when the field is empty or the caret is at the very start (up) or very end (down) with nothing selected, and nothing acts while an input method composes. Esc closes the topmost menu or sheet and otherwise lets go of the message box without touching its text. `?` outside a text field opens a sheet that lists the keys (a lazy chunk; en and zh-TW wording). Ctrl/⌘ K, which opens the search, now also ignores an input method's composition. The handler is a part that loads after the first paint, about 0.1 KB gzipped more in the first load.
- A message nobody has seen yet wears an unread frame: a soft ring and glow in the accent colour, uniform on every side (no thick or one-sided border), in the modern and camelot looks, light and dark. It marks the messages past the person's read marker as the room opened, and those that arrive while the tab is hidden or the log is scrolled away from its end, in agent, group, thread and host rooms. The person's own messages, lines the server wrote, internal notes and a message that arrives while they are watching the end of the log do not get one. Passing a pointer over a message, focusing it with the keyboard, or tapping it clears its frame, each message on its own; on a touch screen a frame also clears once the message has stood at least half in view (or half of the screen, for a long one) for one and a half seconds, through one IntersectionObserver. It is only a look: what the server counts as read, the read API and the "New messages" divider are unchanged, a cleared frame stays cleared until the page is reloaded, and `prefers-reduced-motion: reduce` removes it without the fade. The code and its styles load with the read marks (the lazy host chunk), not with the first page.

### Changed

- Clearing finished dispatch threads no longer asks first, however many there are: **Clear finished** in a room's list of threads and the new menu items clear at once, and the notice's Undo is the way back

## [0.26.2] - 2026-10-30

### Added

- Opening a room from a seat of the round table is a dive: the view zooms toward the seat that was tapped, creeping at first and then rushing in (`cubic-bezier(0.7, 0, 0.84, 0)`, about 380 ms), and the room settles in already at full size, with no blank frame. A mouse click, a tap and a key press on a seat all do it, and the camera of the 3D table dives into a seat from the whole ring the same way. It uses transform and opacity only, a second tap during the zoom is dropped, Back or leaving the table mid-zoom gives the view back and opens nothing, and `prefers-reduced-motion: reduce` switches at once. The code is part of the round table's lazy chunk, not the first load.
- Dispatch threads in the room list are cards: the title, the room's knight, an in-progress or finished badge, the time and the unread count, with a going-on thread tinted and a finished one at rest. Swiping a finished card to the right clears it (the card slides out, the list closes the gap, and a notice offers Undo for five seconds); a going-on card gives a little and springs back. Holding a card or right-clicking it, or the menu button on a finished one, opens a menu with "Clear this thread" and "Clear all finished"; Delete on a focused finished card clears it, and "Clear finished" in the header of the finished threads clears them all, asking first with the count when there are more than five. Reduced motion skips the slide. The undo is two new owner routes, `POST api/rooms/<thread>/undismiss` and `POST api/rooms/<room>/undismiss-threads` (body `{ "threads": [<keys>] }`, at most 100 keys under that room), which put dismissed threads back on the list for every owner.

### Changed

- The page's word for an agent is now "Knight" in every look: lists, sheets, menus, the table, notifications and the server's refusals. The main agent is the "main knight". The model picker's "Follow the assistant" row is "Default model", and the sheet shows the model it resolves to when it knows it. Agents over MCP outside Discord are "Outside AI clients", and the agent server is the "Bot server". Text only: identifiers, API fields and configuration keys are unchanged.

## [0.26.1] - 2026-10-30

### Added

- `HostCard.keep`: a card the host still wants (a ticket's pinned card while the ticket is open) survives its kind's `retention.textDays` sweep for as long as `card` or `updateCard` passes `keep: true`; `updateCard` without it makes the card ordinary again. Adds the migration `web-host-cards-keep` (a `keep` column).
- `WebApp.rooms.context(room, { limit?, messageChars? })`: a host room's recent messages as the channel-context block `CHANNEL_CONTEXT.read` gives a turn, for a host that starts a turn from a room's `send` hook and has no addressing message. It marks nothing handed over, so a retry reads the same.
- `auth.onSessionVerified(principalId)` for `oidc`: called when a request or an open socket proves a live session, at most once per session every five minutes, so a host can count a person who only has the app open as present. It is not awaited; an error it throws is logged and never fails the request.
- Typing `@AI` as the first word of the box works as the toggle, in a host room that offers both ways and in an agent or group room that offers the `@AI` switch for notes. The word counts in any case when a space, a colon, a comma or the end of the text follows it. While it is there the switch shows on and locked, and it returns to the person's own setting when the token is deleted; the page sends the message with an explicit `mode: "turn"` and cuts the leading token (and the space, colon or comma after it) from the text. Only typing counts: `@AI` later in the text, inside an address such as `a@ai.com` or a word such as `@AIX`, in pasted or dropped text, in a restored draft or in a quote is plain text and the message goes as the switch says. This is the page's shorthand only; the server never reads a message's text for it, so a `note` frame whose text starts with `@AI` stays a note, and only an explicit `mode: "turn"` from a viewer who may send turns starts one. `Composer.onSend` gets a third argument, whether the person addressed the agent, and `Composer` takes `onAddressed`; `ModeToggle` takes `locked`. Rooms without the switch are unchanged.
- Internal notes in an agent or group room: an agent or group room that more than one person reads (the host has more than one owner) gets an `@AI` switch on the composer, on by default. Off, the message is an internal note: it is stored in the room's log with its author, shown live to every other owner and in the history with the author's name and picture and an "Internal note" marker (zh-TW has its own wording), and never given to the agent: no turn runs, it is not in the agent's session, and it is not in any channel context. The server says which rooms take notes: `RoomView.notes` is `true` on the agent and group rooms of a host with more than one owner, absent otherwise, so the page does not guess. A note is a `send` frame with `mode: "note"` (the frame the host rooms already use); a stored note carries `RoomMessage.note: true` (additive column `web_room_messages.note`, migration `web-room-messages-note`). A host with one owner behaves exactly as before: no switch, no new field in the room list or the history, and a `note` frame is still refused as `bad_frame`. The fixture takes `FIXTURE_OWNERS=2` to try it with Ada and Bob.
- The package entry exports the host-facing API: `WEB_APP` and the types `WebApp`, `HostRoomKind`, `HostPage`, `HostCard`, `Viewer`, `OpenTarget`, `ActionResult`, `LinkProver`, `OnboardingStep` and `Notices`, so a host plugin no longer mirrors them.
- The `description` option, and `<meta name="description">`, `og:title`, `og:description` and `og:image` on the page, so a search result and a link preview have a title, a line and the mark. Without `description` a line is derived from `title`.
- `<mount>/icons/mark.svg`, the round-table mark.
- The tab shows a small red dot on its icon, top-right with a white ring, while anything waits (cards waiting, notices, unread messages), and the title leads with `(N) `. The dotted icon is drawn in the browser from the page's own icon, so a host's `icons.dir` keeps its look; Safari ignores a changed tab icon, so there the title's count is the signal. It is a lazy chunk that loads after the first paint. Unread messages now count in the title too, not only cards.

### Changed

- README and the `Notices.raise` doc: a notice's `tag` is the dedupe key, the push tag and the acknowledgement key, visible to the people the notice is for; put no private id in it.
- A host may name the `table` pane for a member or an admin (`panes: { owner, admin?, member }`, with that tier's `rooms` pane too; the default lists still leave it out). Their table seats the host rooms their kinds let them list, newest first, not agents: the agent rooms stay the owners'. A seat is lit by its room's own `activity` and cards, which reach a socket only for a room the person may read now, and a tap opens the room's page, where the kind's `access` decides what they may write and press. There is no dialogue box, seat menu or "Who's at the table" sheet for them, and no new route. `overview`, `workspace`, `skills` and `connectors` stay owners-only. The owners' table is unchanged.
- Following a host room now also sends the follower the room's `activity` frame when a turn is already running, so a seat does not wait for the next change to show it.
- `HostRoomKind.buttons` may return a promise, for a host whose rights source is async.
- README: `WebApp.rooms`, `.notices`, `.pages`, `.onboarding` and `.push` throw until the plugin started; `notices.onAck` is available only after start.
- An ordinary folder is a light section header (chevron, name, count, ⋯), left-aligned like the Home and Pinned labels, not the boxed grey card, which stays for the archive. A folded folder shows a small overlapping stack of the pictures of its first four rooms and, when it holds more, how many more (`+2`).
- An owner can take a finished dispatch thread off the room list: a remove button on each finished row, and "Clear all" in the fold of a room's finished threads. The thread leaves the list for every owner and every open page at once; it is hidden, not deleted, and stays readable by its address and through the links in its room. An open thread cannot be removed (409). The mark is the new column `web_threads.dismissed_at` (migration `web-threads-dismissed`, additive). Routes: `POST api/rooms/<thread>/dismiss`, `POST api/rooms/<room>/dismiss-threads`, and `GET api/rooms/<thread>` for the view of a thread the list does not carry (owners only, like the rest of `api/rooms`).
- `HostPage.icon` and `HostRoomKind.icon`: an optional name from the console's own icon set (`HOST_ICONS`, type `HostIconName`, exported): `chat`, `link`, `activity`, `users`, `megaphone`, `qr`, `settings`, `bell`, `file`, `list`, `shield`, `lock`, `sparkle`. A page's icon shows in the navigation (the list icon stays the default), a kind's beside its section in the room list. A name outside the set is dropped and the default shows. `ConfigView.pages[].icon` and `.kinds[].icon` carry it. The new glyphs load only when a page names one.
- A host room where a viewer may send both a note and a turn shows one `@AI` toggle over the composer's bar instead of the two chips "Note" and "Ask the agent": off sends a note for the room's people only, on sends a turn the agent answers, and the box's hint follows ("Write an internal note…" / "Ask AI…", never naming the room as a recipient, in every shipped locale). The toggle stands in the composer's column (it sat at the pane's edge on a wide screen) and is at least 44 px high. A room open to one way only shows that way's hint and no toggle. `Composer` takes `placeholder` and `above`, and `ModeToggle` is a piece of its own, for any room that offers the choice.
- `HostRoomKind.sendWording`: a kind may word the toggle (`turn.label`) and each way's hint (`note.placeholder`, `turn.placeholder`); text only, a label cut to 40 characters and a placeholder to 100. `HostRoomView.wording` carries it.

### Fixed

- Without a session only the icons the page, the manifest and the sign-in pages link answer (`192.png`, `512.png`, `maskable-512.png`, `apple-180.png`, `badge-96.png`, `mark.svg`, `mark-maskable.svg`); another file a host keeps in `icons.dir` stays behind the sign-in.
- In an agent or group room that more than one owner reads, every owner message was drawn as the viewer's own (right-aligned, accent bubble), so Bob saw Ada's messages as his. A message is the viewer's own only when its author's principal (`RoomMessage.principalId`, which the server already stores and sends on owner messages) is the viewer's; another owner's message is drawn as someone else's, with that person's name and picture, as in host rooms. A message stored without a principal is the viewer's only where one owner reads the room; where several do, it is drawn as an owner nobody can name, never as the viewer's. A room one owner reads draws exactly as before.
- A folder's header no longer turns into an unreadable light fill with white text when the pointer rests on it (on a phone the highlight stuck after a tap), and its title is left-aligned, not centered. The base rule `button:hover:not(:disabled)` out-specified the header's own style; its hover, press and keyboard focus now tint the label and keep its text colour in every look and scheme.
- A row of the room list that is held and dragged on an iPhone now lifts and reorders. iOS Safari lets a page stop a finger's scroll only if a non-passive `touchmove` listener existed when the finger went down; the lift added its own after the hold, so the first move scrolled the page and the browser cancelled the drag. While a row that can be lifted is on the page, a no-op non-passive `touchmove` listener is now held.
- The plain room list (no pin and no folder yet) keeps Agents and Groups by latest activity, as the arranged list and the drawer do. Before, it kept the order the server listed them in, so a room you had just talked to did not move up, even after a reload.
- Under path routing the manifest and the home-screen icon links come after the page's base, so a page opened at a room's URL (`<mount>/room/<key>`) still finds them.
- The page now has a tab icon: the round-table mark, linked as `rel="icon"` on the app, the sign-in page and the sign-in flow's pages, so a browser no longer asks the site root for `/favicon.ico` and gets a 404. A host's own `icons.dir` is kept (add a `mark.svg` to it to replace the SVG too).
- The manifest and the icons answer without a session in `oidc` and `password` mode, so the sign-in page and a link preview have an icon. They were redirected to the sign-in. Nothing else below the mount is open.
- The served page carries the host's `title` in `<title>` from the first byte; it said `Console` until the script ran.

## [0.26.0] - 2026-10-30

The core peer range is now `>=0.26.0 <0.27.0`.

### Fixed

- A card or an unprompted reply in a host room no longer pushes to every owner's phone; host rooms reach phones only through notices.
- A file an agent attaches in a host room is bound to the room and the kind's file retention, so its readers can download it (before, only owners could, and the 30-day agent sweep applied).
- Answering a card in a host room asks the kind's `access` with the person's roles, so a role-gated reader is no longer refused or dropped from the room.
- A link with a tab, newline or space is no longer taken for a path of this origin.

### Changed

- A running turn's strip shows only its three newest tool calls; a button counts the earlier ones and opens them all (and folds them again).

## [0.25.0] - 2026-10-29

The core peer range is now `>=0.25.0 <0.26.0`.

### Added

- Make, archive and arrange agents. The **+** button of the room list and of the switcher drawer opens a menu: **New agent**, **New group** and **Archived**. New agent takes a name, the permanent name (`^[a-z0-9-]{1,32}$`, filled in from the name until typed by hand), the prompt, a model, an optional opening task and a look (the one its role suggests, or one picked in the character creator, which opens in place of the form), and opens the new agent's room. A bad or taken name, an unusable model, a bad look field (`400 {error, field}`) and an unknown skill are refused with the agent server's words before anything is made.
- Archive and restore. **Archive agent** and **Archive group** are in the agent sheet, the room's ⋯ menu and the long-press menu of a row (not on the coordinator's room, which cannot be archived), and ask first, naming what they archive. **Archived** lists archived agents and groups with Restore and Delete; Delete is only for an archived one, asks first and names it, frees the name, and clears the room's messages, cards, mute and modes in this app, and the dispatch threads under it with their messages and cards. Restoring an agent does not put it back in its groups; a group is restored only while all its members are active.
- Skills. The agent sheet lists the host's skills (the Skills pane's catalog when the host supplies one, else the skills addon's) with a switch each, applied as it is flipped. Built-in skills stay on; a host without the skills addon shows no section.
- Groups. **New group** and **Edit group** (the group's header name, its ⋯ menu, its row's menu) take a name, 2 to 6 members in the order picked, and the host; Edit sends only what changed.
- New owner-only routes, with the tier read again, the console `Origin` on every write, `404` for an agent, group or room that does not exist and `400` for a bad body or what the agent server refuses: `POST api/agents` (`201`, the profile), `POST api/agents/<name>/archive`, `POST api/agents/<name>/restore`, `DELETE api/agents/<name>`, `GET` and `PUT api/agents/<name>/skills` (`{add?, remove?}`, one change), `POST api/groups` (`201`), `GET`, `PATCH` and `DELETE api/groups/<name>`, `POST api/groups/<name>/archive` and `restore`, and `GET api/archive`. They call `AgentTeam.createAgent`, `archive`, `restore`, `remove`, `createGroup` and `updateGroup` and the skill registry's `attach`, and tell the open pages to read the room list again. Needs `pi-roundtable` with those methods.
- The new sheets (the new agent form, the group editor and the archive) are one chunk that loads when first opened; the creator takes an `onPick` mode that hands back the look instead of saving it.
- Main prompts. **Main prompts** (a link in Settings, shown only on a host with prompt documents) lists the documents the host registered through `PROMPTS` (`shared` and `guest` from `prompts.*`, and a plugin's own, such as a persona), each with a "Differs from the file version" badge and who set the override and when. One opens in a full-screen sheet with the text in force, **Review changes** (a line diff against what the text was read as, nothing is saved before it), **Save**, **History** (each change newest first, read against the version before it, **Use this text** takes it into the editor to be reviewed again) and **Revert to the file version**, which asks first and names the document. A save sends the text it was edited from (`base`); when the document changed meanwhile the server answers `409 {error, conflict: "changed", current}`, and the page reads the diff again against the text there now and keeps the draft. The override applies from the agent's next turn.
- Agent prompt history. The agent sheet gains **History** for the prompt: the versions of that agent's prompt, who changed it and when, and **Use this text**, which puts a version into the editor to be reviewed like any edit. An agent has no override layer; its saved prompt is the text in force. A prompt change from the sheet is kept under the owner's name.
- Skills editing. The Skills page edits an agent-written skill's whole SKILL.md (frontmatter and body) in a full-screen sheet, with the same frontmatter and size rules as the skill tools (the server's words are shown), a diff to read before **Save**, a history of versions and a `409` that reads the diff again against the version there now (the file is read with its SHA-256 hash and saved with it as `baseHash`). **New skill** starts from a template, reads as an all-added diff and creates the skill, attached to no agent. A built-in, package or linked skill shows a lock and where it comes from instead of **Edit**. Deleting a skill is not offered: the registry has no safe delete, and an agent still carrying one would lose it silently. A page without the owner app keeps the old hint.
- New owner-only routes, with the tier read again, the console `Origin` on every write, `404` for a prompt or skill that does not exist and `400` for a bad body or what the host refuses: `GET api/prompts` (`{documents}`; a document whose file version cannot be read has `broken`, the reason, and the others are listed as usual; the page marks it **File version cannot be read** and shows the reason instead of an editor), `GET` and `PUT api/prompts/<id>` (`{text, base}`; `409` with `current` when `base` is not the text in force), `POST api/prompts/<id>/revert` (`{base}`, with the same `409`), `GET api/prompts/<id>/history`, `GET api/agents/<name>/prompt-history`, `GET` and `PUT api/skill-docs/<name>` (`{text, baseHash}`), `POST api/skill-docs` (`{text}`; `201`) and `GET api/skill-docs/<name>/history`. `GET api/session` carries `prompts: true` when the host has prompt documents and `skillEdit: true` when it has the skills addon; the flags follow the host only, and each route reads the tier again and answers `403` below the owner. The body of a prompt write may be as large as the document's `maxChars` needs for the new text and for `base` (6 bytes a character at most), more than a plugin's roomy document would fit in a fixed 128 KiB; a larger body is `413`. Needs `pi-roundtable` with `PROMPTS` and the skill registry's documents.
- The editors (prompts and skills) are chunks that load when first opened; the page's first load does not grow.
- Pins and folders for the room list. The owners arrange it together, one layout for the whole app that every device shows: Home first, the pinned rooms in the owners' order, the owners' folders in theirs, and the rest (Ungrouped) by latest activity. A room is pinned or in one folder, not both. A room's menu (and the room header's ⋯) gains Pin or Unpin, Move to folder… and, in the list, Move up or Move down; a folder's header folds (per device, in `localStorage`; the folder with the open room shows open, and a folded folder still shows its rooms' waiting cards and working dots) and has a menu to rename, mute or unmute the whole folder, step and delete (after a question; its rooms go to Ungrouped); the list's ⋯ adds a folder and turns on arrange mode, which shows a ⋯ beside each row. The switcher drawer follows the same order with a heading for each folder.
- Reordering by hand: a finger that rests on a row lifts it, and dragging reorders it within its list or moves it into another folder, the pinned list or Ungrouped (a folded folder opens after the finger rests on it); a held folder header moves the folder. The rows make room, the list scrolls near its edges, the drop place is outlined, and Escape or a drop outside every list cancels. A mouse drags once it moves with the button down; a touch within 32 px of a screen edge never lifts a row. Ungrouped stays by activity, so a row dragged within it goes back. The lists keep their order while a row is lifted, the pinned list and empty folders appear as places to drop, and on Android the browser's own long press is the hold. The arranged list, its folders and styles, the lift code (hand-rolled on pointer events, about 5 KB minified) and the drawer's rows are chunks of their own, so a page with nothing arranged downloads next to nothing for them; Move up and Move down are the keyboard way.
- `GET api/rooms` also answers `pins` and `folders`; new owner-only routes `PUT rooms/<key>/pin`, `PUT rooms/<key>/folder`, `POST api/folders`, `PATCH` and `DELETE api/folders/<id>`, and `PUT api/folders/<id>/mute`, which mutes or unmutes every room of a folder through the rooms' own mutes in one step. Each write rereads the person's tier, needs the console's own `Origin`, takes one advisory lock, answers with the whole layout and sends `changed` to the other pages. Three additive tables, `web_room_folders`, `web_room_folder_rooms` and `web_room_pins`, in the new migration `web-room-layout`; nothing is dropped, and a room that no longer exists keeps its place and is not shown. Types `FolderView` and `LayoutView`, and `RoomsView` extends the latter.
- Deleting an agent or a group also drops its pin or folder place.
- Who sits at the round table. A **Who's at the table** button in the page's header opens a sheet (a bottom sheet under 720 px, a dialog wider) that lists every agent with its picture and a switch. Taking an agent off the table is muting its room's push (`PUT rooms/<key>/mute`, shared by every owner and device) and putting it back is unmuting it, so the table, the agent sheet and the room menu share one switch: the table seats exactly the agents whose room is not muted, and muting a room anywhere takes its agent off the table. **Leave the table** is also in a seat's menu (long press, right click or the Menu key; the scene's new `onSeatMenu` option and `seatAt`) and in the dialogue box's ⋯ button. The table re-seats at once and keeps the camera still unless it was on the agent who left, when it returns to `#/table` in place. With everyone off the table the page shows an empty state with the sheet's button; an off-table agent stays in the rooms list with its bell-slash; a group room's table still seats all its members. Traditional Chinese for the new wording.
- Leaving and joining play a short show in the hall's style. A leaving seat squashes and vanishes in flat, outlined smoke clouds that drift up with a few sparkles (about 0.7 s), the others glide to their new places, and a joining seat rises out of a small rune circle with a bounce and a column of light (about 0.85 s). The pictures are drawn on small canvases and disposed when the show ends. Under reduced motion the picture only dips and returns; the 2D fallback fades in over a ring and out inside a puff with CSS. A seat's picture is kept across rings, so the others do not flicker while the ring is rebuilt.
- Traditional Chinese for the new wording.

### Changed

- The search palette (⌘K) and the schedules pane are lazy chunks, and the question and sheet hosts (agent, team, confirms) share one, so the page loads them after the first screen instead of with it.

### Fixed

- The round table's overview keeps every seat and its name in the picture on a phone. It left half a name's width clear of the sides (the names are page text, about 44 px each side of a seat) and counted the standee's emphasis strokes, which stand wider than its board; a window resized during a camera turn now ends that turn on the new picture's overview.

## [0.24.2] - 2026-10-29

- Release in lockstep with pi-roundtable 0.24.2; no package-specific behavior changes. The core peer range stays `>=0.24.0 <0.25.0`.

## [0.24.1] - 2026-10-29

- Release in lockstep with pi-roundtable 0.24.1; no package-specific behavior changes. The core peer range stays `>=0.24.0 <0.25.0`.

## [0.24.0] - 2026-10-29

The core peer range is now `>=0.24.0 <0.25.0`.

### Added

- The files pane (`workspace`, called Files). The owner browses the agents' workspace, reads files highlighted by CodeMirror 6, and edits, creates, renames and deletes them, on a phone (drill-down, a bottom bar above the keyboard, 16 px editor font) and on a desktop (a resizable tree that remembers its open folders, breadcrumbs, Cmd/Ctrl+S and Cmd/Ctrl+F). It shows `AGENTS.workspace`, the agents' working directory (`agents`) and scratch directory (`scratch`), and `workspace.roots` adds more places: `{ id, label, dir, writable? }`, with `writable` false unless set; `workspace.agents` and `workspace.scratch` set to `false` leave the two out, and a root that is or contains `dataDir` stops the start. The pane is in the default `panes` only when there is a place to show, and a default place that holds `dataDir` is left out with a warning instead of stopping the start; listing the pane without one, or without `rooms`, stops the start. See [the README](README.md#the-files-pane).
- Saves that cannot overwrite a partner's change. A file is read with its SHA-256 hash and saved with it as `baseHash`; the server compares again just before replacing the file and answers `409` with the file as it is (or `gone`) and writes nothing. The page opens a dialog with Copy my text, Reload and Save mine anyway (confirmed a second time), and looks at an open file on focus and every 5 s, with a banner while an edit is open. A save writes a temporary file beside the original with its mode, flushes, re-checks that the directory is still the one inside the place and the file still regular, and renames it; it keeps the line separator, a byte order mark and the final newline.
- New file, New folder, Rename and Delete. None replaces something that exists (`409 exists`); Delete moves to `.rt-trash` at the top of the place, which Trash lists with Restore (never over an existing file) and Delete for good. A link is deleted as a link.
- The rules that keep it inside the places. Every call, a read too, needs an owner and a change needs the console's `Origin`; a path is `400` for a NUL, a leading `/`, a `.`, `..` or empty segment, or more than 4,096 bytes; each directory on the way is resolved with `realpath` and must be inside the place, and a place's own real directory is fixed where it is first seen; a symlink is listed with whether its target is inside, opened as its target when inside, shown and never read or written when outside, and never written through; pipes, sockets and devices are never opened; a file is opened without following a link and its handle compared with what was checked. `.git` (any case) is read-only at any depth and in any place, a place that is not writable refuses every change, a file over 2 MiB is metadata and a download, over 1 MiB is not edited, a text over 1 MiB is `413`, a download is at most 50 MiB, and a directory lists 2,000 entries. NUL bytes or invalid UTF-8 make a file read-only; a picture, PDF, sound or video previews only when its extension is on the allowlist and its bytes agree (PNG, JPEG, GIF, WebP, SVG, PDF, MP3, WAV, OGG, MP4, WebM); it is served inline with its own type, `nosniff`, `frame-ancestors 'self'`, a strong ETag, byte ranges and `Cache-Control: no-store`, under a `sandbox` policy that loads nothing (a PDF has none, because a browser's viewer does not draw under one). An SVG is served inline and sandboxed, and the page shows it only through `<img>`; HTML and XML are always downloads. Saves, creations, renames, deletions and restores are logged with who, where and short hashes, never contents, and refused escapes as warnings. The REST is under `api/workspace`.
- The editor is CodeMirror 6 (state 6.7.6, view 6.43.15, language 6.13.1, commands 6.11.1, search 6.7.2, and languages for TypeScript and JavaScript, JSON, Markdown, CSS, HTML, Python, YAML, Go, Rust, SQL, XML, shell, TOML and Dockerfile), pinned exactly as development dependencies like React. It and each language are chunks of their own that load when a file first opens; the service worker caches them when fetched and does not precache them (the code they share is left to the browser's cache), and never caches `api/workspace`. The editor sits in a shadow root with adopted stylesheets so the page's Content-Security-Policy, which does not apply a `<style>` element, stays as it is. Its colors are the `--code-*` CSS variables in `tokens.css` and, for Camelot, `styles/camelot.css`, so a look or a light/dark switch recolors it at once.
- Traditional Chinese for the new wording, and `WorkspaceRootView`, `WorkspaceFileView`, `WorkspaceListView`, `WorkspaceSaved`, `WorkspaceConflict` and the other types of the pane's API in `src/api-types.ts`.

- Skin tones from the host. `GET api/config` carries `characterSkins`, the six `#rrggbb` colors of the host's `characters.skins` (the character kit's own by default), and the page draws every character, the creator's skin swatches and the round table's seats with them, so a stored look keeps its skin index and takes the new tones as they are. Pass `characters: { skins: EAST_ASIAN_SKINS }` (from `pi-roundtable/characters`) for light East Asian tones. Needs `pi-roundtable` with the option (`HostEnv.characterSkins`).
- A room switcher on phones (screens under 1024 px wide). A swipe right over the messages pulls in a drawer of rooms that follows the finger and snaps open past 40 % of its width or on a fast flick; a tap on the header picture opens the same drawer. Swiping left, tapping outside, Escape or the system Back closes it: opening pushes a history entry, so Back closes the drawer before it leaves the room.
- The drawer lists each room with its picture, name and status (working, cards waiting, yolo, long-running); rooms with a card waiting come first under "Waiting for you", the rest follow by latest activity, and a search field narrows the list. A tap on a row opens that room in place, with no list page in between.
- A room keeps the text typed in its message box and not yet sent while the person is in another room (kept for the page's lifetime; attached files are not kept).
- The swipe never starts from a screen edge: a touch that begins within 32 px of the left or right edge is ignored and left to the system, since many phones use an edge swipe for Back. It also needs mostly horizontal motion (|dx| > 1.5·|dy|, at least 24 px) and ignores touches that begin in a field, a code block or table that scrolls sideways, or a card's option row (`data-swipe-ignore`). It slides with the console's motion lengths, which go to zero under `prefers-reduced-motion`.
- Traditional Chinese for the new wording ("Switch rooms").
- One action menu for a long press, a right click and the keyboard. A touch that rests 450 ms (and moves under 10 px, and does not scroll) opens it with a short vibration where the phone has one; a right click opens it at the pointer (Android's own `contextmenu` after a long press is answered once); the Menu key and Shift+F10 open it from the focused row. On a phone width (under 720 px) it is a bottom sheet that Back, Escape, a tap outside and a drag down close, like the drawer; elsewhere it is a popover at the pointer that keeps inside the window, takes focus, moves it with the arrow keys, Home and End, keeps Tab inside and closes on Escape, a press outside, the person's own scrolling or a resize. The lift that ends a hold does not also follow the row's link. Rows are not selectable and show no system callout while a message's words stay selectable.
- Where the menu opens: an agent's or group's row in the room list and in the drawer (Edit agent, Change look, Yolo mode and Long-running mode as switches, Start over with its confirm; a group has no edit or look, a dispatch thread has no menu); a message (Copy, Copy as Markdown, Quote reply, Select text, and Share where the browser can; Copy takes what is selected inside the message when something is); a message's picture (Agent profile); a card (Copy details: title, text, tool, action, input and files); a file or picture (Download, and Share where the browser can, sending the file itself where the browser allows it and its address otherwise). The innermost target answers, so a file chip's menu opens instead of its message's.
- Edit agent opens the agent's profile, and Change look opens it at the character creator. From the phone drawer the drawer closes first, so Back does not return to it. Quote reply puts the message as a Markdown quote into the room's message box below what is typed, and keeps it in the room's draft when the box is not open.
- A message takes focus (a tab stop) so the Menu key can open its menu.
- Traditional Chinese for the new wording.
- The agent sheet. Tapping the room header's name (an agent's room; a group has none) opens it, and so do Edit agent and Change look in the menus, the room's ⋯ menu and an agent's picture in a message. It is a wide sheet on a desktop and a bottom sheet on a phone. The header's picture stays the switcher's button on a phone, so each tap target has one meaning. It holds what the old profile page edited (display name, prompt, model, thinking level, and the character creator, which Change look scrolls to) and:
  - A prompt editor with a Full screen button that opens the text in a window-sized sheet, and, when the prompt changed, a Review changes step before the save: the changed fields, then the prompt as a line diff with added and removed lines marked. A save that leaves the prompt alone goes straight through.
  - Model and thinking level as chips (the saved choice is pressed) in place of two drop-downs; the thinking levels read in the console's language.
  - A Notifications switch. Off mutes the room's push for every owner and device.
- Per-room push mute. `PUT rooms/<key>/mute` with `{muted: boolean}` (an agent's or group's room, an owner, the console's own Origin, like the other writes; `404` for a room that is not the app's or is a thread, `400` for a body without a boolean) stores the room in a new table, `web_push_muted_rooms` (created idempotently by the web plugin's migration), and tells every open page to read the room list again. The room list gives a muted room `muted: true`. An agent's post in a muted room, or in a thread under it, is not pushed; a waiting card, the long-running cap and a notice (which always names the home room) still are. The quiet hours still hold a notice. A mute that cannot be read does not silence the owner, and logs a warning. Muting is the owners' choice for the room, not a device's. A muted room shows a bell-slash in the list, the drawer and the header, and Notifications is an item of the room menu, the row and drawer menus (a checked item means pushes are on) and the room's ⋯ menu.
- The router's `navigate` takes `{ replace: true }` for a step that stands in for another.
- Traditional Chinese for the new wording.

### Changed

- The characters' parts are drawn medieval (the core's change): the creator's strips show a biretta, a chaperon, a pilgrim hat, an iron skullcap, a mail hauberk, a doublet, an astrolabe, dividers and the like in place of the modern ones, under the same part ids. The English names are in `character-labels.ts` and the zh-TW names in the built-in catalog (`character.hat.mortar`, `character.hat.goggcap`, `character.hat.beret`, `character.hat.goggles`, `character.hat.tallcap`, `character.hat.tricorn`, `character.hat.hardhat`, `character.hat.toque`, `character.hat.cavalier`, `character.hat.fcap`, `character.hat.sailor`, `character.outfit.armor`, `.apron`, `.chef`, `.coat`, `.overalls`, `.vest`, `.sailor`, `character.prop.flask`, `.map`, `.telescope` and `.wrench`); a host that words them itself keeps its wording.
- The test that holds the characters to their share of the first load allows 16 KB gzipped (was 15 KB), for the skin tones the page now reads.
- The agent's own page is gone. `#/agent/<name>`, from a bookmark or an installed app's history, opens the agent's room with the agent sheet on top, in place of its own history entry, so Back goes where it would have gone from the room; a name that is not in the room list goes to the list. The wish "open at the creator" that Change look made is now a flag of the sheet.
- `Sheet` and `Dialog` take `size: "full"`, a window-sized panel. A sheet inside a sheet closes alone: its `cancel` (Escape) and `close` events no longer reach the sheet around it. Text that is visually hidden inside a sheet is positioned against the sheet's body, so a scroll to an element no longer scrolls the sheet's header out of sight.
- The room's menu (the ⋯ button) loads when it is first opened instead of with the page.
- A history step that lands on the page already shown no longer redraws the page or scrolls it to the top.
- `Dialog` is now a thin wrapper over `Sheet`, with an optional `size: "wide"` for documents. The panel has a padded header (title truncating with an ellipsis, an icon close button labelled "Close"), a hairline divider, a body that scrolls under a fixed header, and a uniform border; on phones it is a bottom sheet with a grab handle that can be dragged down. The Skills page's SKILL.md view uses the wide size and lists the frontmatter as a two-column key/value list (leaving out a `name` that repeats the title) above Markdown with a 72-character measure, where code blocks and tables scroll inside themselves. The fixture app now serves the Notes and Skills panes.
- The questions "Turn on yolo mode?" and "Start over?" are drawn by one host for the whole app, so the room menu, a row's menu and the drawer ask the same question in the same words.
- The round table is a council hall drawn in one style. The scene is the same flat, cel-shaded illustration as the characters (a stepped tone gradient on every surface and a dark outline round every solid shape, no photographic textures): a night stone hall of slate and navy with a teal rune circle on the floor, banners, torches with a flat flame, a stained-glass window with moonlight, and a ring of tall dark-wood podiums with a gold nameplate on the front and back. Light is the same hall by day (warmer stone, sun through the window); the Camelot look recolours the banners and the trim and leaves the hall alone. An agent stands behind its podium as a waist-up standee: the character without its frame, cut out along its outline with a thin light rim, turning to the camera within limits. A thinking seat shows a "…" badge and bobs, a waiting seat a gold "!", a speaking seat a light on its podium; a "done" and an "error" seat have a tick and a cross. The owner's own podium is the camera's home, and a ring of more than twelve agents shows twelve and a "+N" podium. Names are drawn through a font stack that carries Chinese (`system-ui`, PingFang TC, Noto Sans TC, Microsoft JhengHei), so a zh-TW name is lettered as the page shows it; the old 3D labels printed boxes.
- The table has two cameras. The overview stands behind the owner's podium, raised, and a drag or swipe turns it round the ring and snaps to a podium; a wheel turn or a pinch moves in on the podium across the ring and back out. The close-up of a speaker stands low inside the ring, tilted a little, with the speaker large and the others soft behind it, and thin speed lines flash for 400 ms on a new speaker. A turn follows the ring the shorter way and takes 450 to 650 ms. Under `prefers-reduced-motion` the camera cuts, and there are no speed lines, bob or flicker. A swipe never starts within 32 px of the screen's edge. The scene stops drawing while the page is hidden or the table is off screen, draws a few frames a second while nothing moves (so a torch flickers without keeping the GPU busy), and caps the pixel ratio at 2 (1.5 on phones). three.js stays a lazy chunk of its own.
- The names of the seats are page elements laid over the podiums, not a texture: at least 12 px on the screen at any distance, in a font stack that carries Chinese, and each is a button for the seat, so a name can be tapped and a keyboard reaches every seat. The agents stand side by side across the ring from the owner's own podium, which sits low at the near edge so the rune circle and the other podiums are in view, and the standees stand about half as large again, chest and hands over the desk. The standee's board has a dark line outside its light rim and a thickness in a mid tone of the seat's colour, so it reads on the fairest skin. A speaking seat gets the concept art's three gold emphasis strokes beside its head, which pop in with a small bounce.
- A dialogue box on the Round table page. Tapping a podium (or its name) turns the camera to that agent, and a box slides up as the camera arrives, with a nameplate tab in the speaker's colour and picture, the line being said (Markdown, typed out while it streams, a tap or Enter shows it whole, no typing under reduced motion), the cards waiting for an answer in the room's own card components, and the room's message box beneath, with its unsent text kept per room. A Log button opens the room's whole message list as a sheet over the scene; a "back" button returns to the whole ring. The address is `#/table/<agent>` (an agent's name or the key of its room): Back returns to the whole ring, a link opens the scene at that agent, moving from one agent to another replaces the address, and an address that names nobody seated goes back to `#/table` in place. Traditional Chinese for the new wording.
- A group room's "Table" button now switches the room between its list and the scene, and the choice is kept per room (it opened a panel or sheet with the members' table before). In the scene the whole group conversation runs in the dialogue box, the camera turns to whoever replies and rests on the whole ring while the owner speaks, a seat tapped by hand holds until the next line, and a speaker change never takes the focus from the message box. Under Camelot the compact strip of the members still stands under the header in the list view.
- On a phone held upright the scene fills the top 55 % and the dialogue box the rest, and the box collapses to its nameplate line; on its side the scene is whole and the box lies over its bottom third.
- The no-WebGL table (and the compact strip) draws the same hall in SVG: podiums with gold plates that letter Chinese, standees cut out with a rim and a dark line, the owner's low desk, the focused seat marked, the same palette and the same dialogue box over it.

## [0.23.2] - 2026-10-29

### Added

- Quiet hours for Web Push, 23:00 to 08:00 by default. In the window an agent's post and a notice (the `notify` tool, and a notice another channel delivered) are not pushed, so a night report waits in its room; a card (one waiting, or "Long-running cap reached") is still pushed. The window is read on the console's time zone, through `Intl`, and may cross midnight.
- The option `push.quietHours`: `{ start: "HH:MM", end: "HH:MM" }` (two different times on a 24-hour clock) or `false` for no quiet hours. Anything else stops the start, like the other options.
- Settings shows the window and its time zone to the owner, read-only, in English and Traditional Chinese (`SessionView.quietHours`).

## [0.23.1] - 2026-10-29

### Added

- A built-in Traditional Chinese (Taiwan) catalog, used when `presentation.locale` is `zh-TW`, `zh-Hant-TW` or `zh-Hant` (any case, `_` or `-`). It covers every string the page translates, the character creator's classes (`character.class.<id>`), what each suits (`character.jobs.<id>`), parts and palettes, the sign-in page and the fixed wording of the server's refusals. A key in `presentation.messages` wins over the catalog, and every other locale stays in English. A test fails when a string in the page's code has no entry.
- The round table words its screen-reader labels (the table and each seat's state) through the page's dictionary instead of in English only.
- The page translates the app API's refusals (`There is no such room, agent or file.` and the like) through the same dictionary.

### Fixed

- The header's brand mark shows the served install icon (`<mount>/icons/192.png`, so `icons.dir` changes it too) instead of a fixed sparkle.

## [0.23.0] - 2026-10-29

The package becomes the owner app of a host, and keeps the console that came first.

### Added

- The owner app (`rooms` pane, on by default): the same agent team as on Discord, in rooms of its own, one per active agent and group, with Home the coordinator's. `surface` (default `app`) is the rooms' key prefix and `cardGraceSeconds` (default 120) how long a turn waits on a card. A WebSocket at `<mount>/api/socket` (subprotocol `roundtable.app.v1`) carries messages, Stop, cards (approval, question, questionnaire, time limit), progress, typing, modes and yolo approvals to every open page of every owner; its upgrade passes the console's authenticator and origin, closes with 4401 when the credential lapses (an hour at most under `password`, so a logout or a new password ends it) and with 4403 when its person is no owner, and every frame that changes something reads the owner's tier again. REST under `api/`: `session`, `rooms`, `rooms/<key>/messages`, `rooms/<key>/mode`, `rooms/<key>/start-over`, `uploads`, `files/<id>`, `schedules`, `agents/<name>`, `agents/<name>/character`, `models`, and `avatars/<hash>.png`. Messages are kept in `web_room_messages`, uploads and reply files under `<dataDir>/web/`, and files are served as downloads with `content-security-policy: sandbox` and `nosniff`. A room key a client names must be one of the app's rooms whose agent or group exists, and a message from a visitor a verifier admitted without an actor is refused with `forbidden`. `PANES` gains `rooms`, `schedules` and `table`; `ConfigView.app` tells the page the surface. See the README's "App protocol".
- The owner app's page (`rooms` pane), mobile first: a bottom tab bar under 720 px and a side rail above, with the older panes under "More" on a phone. **Rooms** lists Home (the coordinator's room) first, then agents, groups and dispatch threads, with badges for working, cards waiting, yolo and long-running. A **room** shows each message with its author's picture and name, Markdown with raw HTML left as text, files, a live progress strip (streamed text, tool chips, Stop), and inline cards: approvals with their details and a copy button, questions with options, Other and Cancel, questionnaires, a turn's time-limit card in its own `wording`, and late cards. The composer sticks above the keyboard, takes files (button, paste or drop) and shows Stop while a turn runs. The room's menu turns yolo mode on (after a confirmation that says what it approves) and off, turns long-running mode on and off, starts over (after a confirmation) and opens the agent's **profile** (name, prompt, model, thinking); a banner stays at the top of a room while a mode is on, and yolo approvals appear in the conversation. **Schedules** lists and cancels; **Settings** has the color scheme, an install hint or button, and Log out under `password` auth (`SessionView.auth` tells the page the mode). Ctrl or ⌘ + K switches rooms. Every string is an English key for `presentation.messages`.
- Dispatch threads on the owner app: the app's surface implements the core's `SurfaceThreads`. A coding or background dispatch, or a `message_agent` between rooms, started in a room opens its thread there: one start line in the room, edited to link the thread once it exists (the new `edited` frame), then the dispatch's posts, its cards and its report in the thread's room, where agents speak under their own names and a coding worker's progress is edited in place. A thread's room is read only (`send` is refused with `read_only`) but its cards are answered there. Closing marks the thread closed and keeps it readable; after a restart the host closes the threads the last run left open, with a restart notice. The room list nests each thread under its room with the finished ones folded away (`RoomView.closed`; the list keeps the 30 newest), the start line links the thread's room, and a room list that does not know a thread yet is fetched again before the page says the room is missing. `RoomLog.edit` and `WebThreads.list` are new; `WebThreads.listOpen` is gone.
- Above 1024 px the room list stands beside the open room, with the open one marked. A failed update of the page (code that a release replaced while it was open) reloads once by itself and otherwise shows a card with Reload; any other failure shows the same card instead of a blank page. A message that cannot go says "Not sent" with Try again and Discard, a lost connection shows a banner under the room's header, and answered cards show the answer given. Opening or reloading a room in place (a link, a notification, an installed page restoring its route) works, and Enter that commits an input method's text does not send the message in Safari.
- Ended cards stay in a room's history. An approval, a question, a questionnaire or a time-limit card is kept in the new table `web_room_cards` when it ends, with its outcome (`approved`, `declined`, `answered`, `expired`, `cancelled`, `withdrawn`), who answered, what was answered (the choices and text, or each answer and the note) and when, and `GET rooms/<key>/messages` returns `cards` beside `messages` and `more`: the cards that opened within the page's span, so every card is on exactly one page and stands among the messages by `PromptFrame.at`, as a card sent again after a reload does. A reload, a new tab or an automatic reload no longer loses them, and the page no longer keeps only the newest 30 ended cards: it keeps those of the messages it holds. `prompt_closed` carries `by`, `answer` and `closedAt` too, so a page that watched the card shows what one that reloaded shows; a card that is shown already approved keeps its wax seal still. `ClosedCard`, `CardAnswer`, `MessagesView.cards` and `CardLog` are new; the owner app lists `CardLog.migration` (add only).
- `ServerFrame` `refused` carries `prompt` when the refused frame answered a card, and `PromptFrame` carries `at` (when the card opened), which places a card sent again after a reload among the messages by time.
- Files of any kind, 100 MiB each (the `uploadMaxBytes` option), streamed to disk as they arrive instead of held whole. An image is checked by its first bytes, a UTF-8 text is kept as text (`text/markdown`, `text/csv`, `application/json` or `text/plain`), and anything else as `application/octet-stream` with its own name; the type the browser reported no longer decides, and `ready.uploads.types` is gone. A person may have 16 files and 400 MiB waiting, and a file over the limit is refused with 413 before it is read when its length says so. Stored files are streamed back, not read whole. See the README's "Uploads".
- A paste of 4,000 characters or more becomes a `pasted-text-<n>.txt` chip (with its size and first line; a click puts it back in the box when it fits), and a message over 32,000 characters is sent as `message.txt` with the line "(long text attached)". A full set of file slots says so instead of dropping the file.
- The `auth` option: `{ mode: "none" }`, `{ mode: "password" }` or `{ mode: "verifier", verifier }`. The `verifier` option stays as shorthand for the last, giving both throws, and giving neither still refuses to start. One authenticator now checks every request, page, API and event stream, in place of the server's own admission step, and the owner app's WebSocket upgrade will use it too.
  - `none` must be written out. It serves only on a unix socket or TCP on `127.0.0.1`, `::1` or `localhost`, unless `trustNetwork: true`; it warns at every start, and speaks for the primary owner (or `principal`) through the plugin identity `token:web-console`.
  - `password` reads a secret of at least 12 characters from the environment (`ROUNDTABLE_WEB_PASSWORD` by default), serves a login page with no script, and sets a signed `HttpOnly`, `SameSite=Strict` cookie (`Secure` over https) keyed from `<dataDir>/web/session.key` and the password, so a new password signs everyone out. A failed login waits one second, ten failures in 15 minutes lock every login with `429` and `Retry-After`, and `POST <mount>/auth/logout` clears the session.
- `Verdict.admitted.expiresAt`: when a verifier's assertion lapses. `cloudflareAccess` fills it from the token's `exp`, and `admitAs(actor, expiresAt?)` takes it.
- An installable app (PWA). `<mount>/manifest.webmanifest` (`id`, `start_url` and `scope` are `<mount>/`, `display: standalone`, `title` as the name, colors from `appearance.look`), `<mount>/sw.js` and `<mount>/icons/*`; the page links the manifest with `crossorigin="use-credentials"` so a proxy cookie reaches it. The service worker precaches the hashed assets and `index.html`, serves assets cache-first and navigations network-first with the cached shell as the offline fallback, never touches `api/`, `auth/`, `login`, `files/` or `avatars/`, and returns redirects untouched, so a proxy's login still works and a shared device keeps no data after logout. The package ships the five icons (`192.png`, `512.png`, `maskable-512.png`, `apple-180.png`, `badge-96.png`); `icons.dir` replaces the set, and the release preflight requires `dist/sw.js` and the icons. Settings shows an install button where the browser offers one and the iPhone hint otherwise.
- Web Push for the owner app (`rooms` pane). An owner turns it on per device in Settings, where every device is listed and can be removed; logging out unsubscribes the device. The server pushes only when no page of that owner is in view: when a card opens in an app room ("Card waiting", or "Long-running cap reached" for a time-limit card in a long-running room), when an agent posts in a room that no message from a page started (a schedule's or report's reply, or a late one), and for a `notify` notice, through a new `DirectChannelProvider` named `web:<surface>` (`deliver` writes the notice in the Home room and pushes it, `mirror` only pushes when another channel such as Discord delivered). The payload is sealed for the device with RFC 8291 `aes128gcm` and posted with an RFC 8292 VAPID token, using WebCrypto and the existing `jose`, with no new dependency; it carries a title, the room key and, unless `push.preview` is `false`, the first 120 characters. The VAPID key is made on first start in `<dataDir>/web/vapid.json` (0600) and a file that cannot be read stops startup. A subscription's endpoint must be `https` on a known push service (Google, Mozilla, Apple, Microsoft, or `push.endpointHosts`), or the request answers 400; a 404 or 410, or five failures in a row, drops the device. New routes `GET api/push/key`, `GET/POST/DELETE api/push/subscriptions` and `DELETE api/push/subscriptions/<id>`, table `web_push_subscriptions`, option `push` (`preview`, `endpointHosts` and `subject`, the VAPID contact, which defaults to an https `origin`; push stays off, and devices cannot subscribe, until one is set), and the service worker's `push` and `notificationclick` handlers. `SessionView.push`, `PushKeyView`, `PushDevicesView` and `PushDeviceView` are new.
- Characters in the page (`rooms` pane). Agents are drawn as their composed characters on the room list, in the room's header, in messages, in the room switcher and on the profile, in place of the drawn pictures. Each character moves with its state (`thinking`, `working`, `waiting` while a card is open, `done`, `error`, `sleepy`), which the page works out from `activity`, `presence` and the cards, and stands still under reduced motion; an agent's accent color (`--agent-accent`) colors its row, header, progress strip and composer focus ring. The profile gains a creator: a live preview that cycles the states, the 24 classes, eight palettes and custom colors, strips for the parts, "Suggest from role", "Randomize", and Save through `PUT api/agents/<name>/character` with a refused field shown under its strip. Settings picks the Modern or Camelot look per device, and `ConfigView.look` goes on the page as `data-look`. The page checks every spec with `parseCharacter` before it draws one and injects only `composeSvg`'s output. The character kit loads as a chunk of its own, so the first load grows by under 4 KB gzipped. `RoomState` gains `phase`, `agent`, `outcome` and `presence`, and the labels are the message keys `character.class.<id>`, `character.<kind>.<id>` and `character.palette.<name>`. See the README's "Characters in the page".
- Characters on the server (`rooms` pane). An agent room's `RoomView.character` and `AgentProfileView.character` carry its composed character, and `PUT api/agents/<name>/character` changes it (owner only, at most 4 KiB; `400 {error, field}` for a look that is not a character). `activity` frames gain `phase`, `agent` and `outcome`, a `presence` frame says which agents are busy, even in Discord, and `appearance: { look: "modern" | "camelot" }` sets the default look and the manifest colors (`ConfigView.look`).
- The Camelot look (`rooms` pane). Under `appearance.look: "camelot"`, or a device's pick in Settings, the page takes parchment and night-castle colors with gold, serif headings from the system fonts, gold rules and header corners, the shield frame on characters, a wax seal in the agent's accent on an approved approval card (stamped in 450 ms when the card turns approved while the page shows it, still on a card shown already approved, hanging over the card's lower corner), and a candle and rune strip on the progress strip. The `theme-color` tags and the pre-paint `theme-init.js` follow the look and the scheme, and the script puts `data-look` on the page before the first paint. Settings shows each look as a swatch with a line about it. Everything is CSS and transform or opacity animation, static under reduced motion, with no new font or image. `PAGE_COLORS` (`src/page-colors.ts`) holds the toolbar colors, `themeInitScript(look)` and `presentPage`'s fourth argument carry the look, and `bun run fixture:app` takes `LOOK=camelot`. See the README's "The Camelot look".
- The round table (`table` pane, on by default after `rooms`, and needing it). Every active agent sits at one round table, the coordinator first, in every look: the seat shows the character in the shield, the agent's accent and its state (`sleepy` as `idle`, and `speaking` for the member a group round names), and a click opens the agent's room. A change of face redraws that seat's picture after 300 ms. A WebGL scene (the `three` chunk is fetched when the view first opens, never precached) or an SVG table where there is no WebGL; the camera starts high enough for the ring to fill a phone's canvas, more than ten seats on a phone are also listed as buttons, and under reduced motion the table is one still frame. A group room's header gains a "Table" button (a sheet on a phone, a panel elsewhere) and, under Camelot, a compact strip of its members with the speaker lit. Seat names are drawn in front of the table and of every badge, at 11 px or more (the plates grow with the canvas as far as their neighbours leave room, and where that is not enough the plates carry only their color bar and the seats are listed as buttons under the table), and cut with an ellipsis only when longer than their plate; the seat across the table stands a little higher so the far edge does not cut its head; `?nogl` on the page address draws the SVG table. `PANES` gains `table`; the default `panes` list becomes `rooms`, `table`, `overview`, `schedules`, `conversations`, `notes`, and a host that lists its panes keeps them as written. See the README's "The round table".
- Light and dark color schemes, from one token file (`web/tokens.css`): the page follows the system until the person picks one in Settings or with the header button, which is kept in `localStorage` and applied before the first paint; the switch grows as a circle from the button where the browser has view transitions. Motion is limited to `transform` and `opacity` and stops under `prefers-reduced-motion`.
- `bun run fixture:app`: a host over a scratch PostgreSQL database with scripted agents (`approve`, `ask`, `quiz`, `timeout`, `late`, `stream`, `dispatch`, `exchange`) for trying the app in a browser.

### Changed

- **Breaking:** the default `panes` are `rooms`, `table`, `overview`, `schedules`, `conversations`, `notes` (they were `overview`, `conversations`, `notes`). An explicit list is kept as written, so a host that listed its panes adds the new ones by hand; `schedules` and `table` need `rooms`.
- The `verifier` option is shorthand for `auth: { mode: "verifier", verifier }`; giving both `auth` and `verifier` throws, and giving neither still refuses to start. One authenticator now checks every request, in place of the server's own admission step.
- The agent reads an upload up to `uploadMaxBytes`, not 25 MiB: the app's surface declares `maxAttachmentBytes` as that limit, and `readAttachment` answers `{ path }` of the stored file instead of its bytes, so the host copies a large file from disk without holding it. A file over 25 MiB reaches the turn as a file for tools (not shown to the model, not read by `read_attachment`). The upload route asks the listener for `uploadMaxBytes` plus the form's framing (`maxRequestBodyBytes`), so `uploadMaxBytes` is no longer capped at 120 MiB; any whole number of bytes the listener can be asked for is accepted. `ConsoleServer.routes` takes that limit as its second argument, and `Uploads.read` answers an `AttachmentFile`.
- The theme colour follows the page's scheme (a `<meta name="theme-color">` for each, and `<script src="theme-init.js">` in the head applies a stored scheme before the first paint, as a file because the page's policy allows scripts from itself only); the manifest's colours are the light page's. Buttons, inputs and switches are at least 44 px high on a phone or with a coarse pointer, and control borders and the off switch meet 3:1 contrast. The progress strip has no Stop of its own (the composer's replaces Send while a turn runs), and a time-limit card without its own wording says "Stop turn".
- The fixture host (`bun run fixture`) takes `FIXTURE_AUTH=cloudflare|none|password`, and serves the `overview`, `conversations` and `notes` panes only.
- The Discord link and Cleanup are not offered for an agent group that has no channel: `GroupView.channelId` is optional and the overview card shows neither without it.
- The push subscription routes cap the body at 8 KiB of bytes (the declared length and what streams in) and refuse a body that starts with a byte order mark.

### Security

- `none` and `password` resist the network, not an agent whose shell runs as the same user: that agent can reach the listener's socket, the password variable and `<dataDir>/web/session.key`, and so act as the owner. Only a `verifier` resists it. The README's Authentication section describes the modes, and its threat model says what each does not resist.
- Every write needs an authenticated owner whose tier is read again, the owner app's JSON bodies are counted as they stream against a 64 KiB limit, and a download name's `'`, `(`, `)` and `*` are percent-encoded and bidirectional override characters dropped. The owner app's uploads are streamed to disk and counted, and a form cut short leaves no file behind.

## [0.22.5] - 2026-10-25

- Release in lockstep with pi-roundtable 0.22.5. `engines.bun` is now `>=1.4.4` (was `1.3.0`) so no supported setup runs a Bun with the Brotli decoder bug (CVE-2026-111497). The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.4] - 2026-10-25

- Release in lockstep with pi-roundtable 0.22.4; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.3] - 2026-10-23

- Release in lockstep with pi-roundtable 0.22.3; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.2] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.2; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.1] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.1; no package-specific behavior changes. The core peer range stays `>=0.22.0 <0.23.0`.

## [0.22.0] - 2026-10-21

- Release in lockstep with pi-roundtable 0.22.0. The core peer range moves to `>=0.22.0 <0.23.0`. The skills page shows skills from npm packages, with the package as their source.

## [0.21.0] - 2026-10-20

- Release in lockstep with pi-roundtable 0.21.0. The core peer range moves to `>=0.21.0 <0.22.0`.

## [0.20.0] - 2026-10-18

- Release in lockstep with pi-roundtable 0.20.0. The core peer range moves to `>=0.20.0 <0.21.0`.

## [0.19.2] - 2026-10-18

- Release in lockstep with pi-roundtable 0.19.2. The core peer range stays `>=0.19.0 <0.20.0`.

## [0.19.1] - 2026-10-18

- Release in lockstep with pi-roundtable 0.19.1. The core peer range stays `>=0.19.0 <0.20.0`.

## [0.19.0] - 2026-10-17

- Release in lockstep with pi-roundtable 0.19.0. The core peer range moves to `>=0.19.0 <0.20.0`.

## [0.18.0] - 2026-10-17

- Release in lockstep with pi-roundtable 0.18.0. The core peer range moves to `>=0.18.0 <0.19.0`.

## [0.17.3] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.3; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.2] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.2; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.1] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.1; no package-specific behavior changes. The core peer range stays `>=0.17.0 <0.18.0`.

## [0.17.0] - 2026-10-16

- Release in lockstep with pi-roundtable 0.17.0; no package-specific behavior changes. The core peer range moves to `>=0.17.0 <0.18.0`.

## [0.16.0] - 2026-10-16

- Release in lockstep with pi-roundtable 0.16.0; no package-specific behavior changes. The core peer range moves to `>=0.16.0 <0.17.0`.

## [0.15.4] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.4; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.3] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.3; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.2] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.2; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.1] - 2026-10-15

- Release in lockstep with pi-roundtable 0.15.1; no package-specific behavior changes. The core peer range stays `>=0.15.0 <0.16.0`.

## [0.15.0] - 2026-10-14

- Release in lockstep with pi-roundtable 0.15.0; no package-specific behavior changes. The core peer range moves to `>=0.15.0 <0.16.0`.

## [0.14.1] - 2026-10-14

- Release in lockstep with pi-roundtable 0.14.1; no package-specific behavior changes. The core peer range stays `>=0.14.0 <0.15.0`.

## [0.14.0] - 2026-10-14

- Release in lockstep with pi-roundtable 0.14.0; no package-specific behavior changes. The core peer range moves to `>=0.14.0 <0.15.0`.

## [0.13.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.13.0; no package-specific behavior changes. The core peer range moves to `>=0.13.0 <0.14.0`.

## [0.12.1] - 2026-10-13

- Release in lockstep with pi-roundtable 0.12.1; no package-specific behavior changes. The core peer range stays `>=0.12.0 <0.13.0`.

## [0.12.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.12.0; no package-specific behavior changes. The core peer range moves to `>=0.12.0 <0.13.0`.

## [0.11.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.11.0; no package-specific behavior changes. The core peer range moves to `>=0.11.0 <0.12.0`.

## [0.10.0] - 2026-10-13

- Release in lockstep with pi-roundtable 0.10.0; no package-specific behavior changes. The core peer range moves to `>=0.10.0 <0.11.0`.

## [0.9.13] - 2026-10-13

- Release in lockstep with pi-roundtable 0.9.13; no package-specific behavior changes.

## [0.9.12] - 2026-10-11

- Release in lockstep with pi-roundtable 0.9.12; no package-specific behavior changes.

## [0.9.11] - 2026-10-11

- Release in lockstep with pi-roundtable 0.9.11; no package-specific behavior changes.

## [0.9.10] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.10; no package-specific behavior changes.

## [0.9.9] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.9; no package-specific behavior changes.

## [0.9.8] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.8; no package-specific behavior changes.

## [0.9.7] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.7; no package-specific behavior changes.

## [0.9.6] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.6; no package-specific behavior changes.

## [0.9.5] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.5; no package-specific behavior changes. 0.9.4 was tagged but never published.

## [0.9.3] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.3; no package-specific behavior changes.

## [0.9.2] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.2; no package-specific behavior changes.
- The README named `>=0.8.0 <0.9.0` as the peer range of pi-roundtable; it is `>=0.9.0 <0.10.0`.

## [0.9.1] - 2026-10-10

- Release in lockstep with pi-roundtable 0.9.1; no package-specific behavior changes.

## [0.9.0] - 2026-10-09

- Admit only owners, each as their own principal: the verifier reports who signed in (`Verdict.actor`, built with `admitAs`), and the console reads the host's `IDENTITY`, never making or claiming a principal. An identity linked to anyone but an owner is refused, and so is one linked to no one, on a single-owner host too, with one warning per identity that names the line to add to `access.owners[].identities` and the `roundtable principal link` command. An identity of the `legacy` provider, an alias 0.9 keeps for a 0.8 id, is refused. A verifier that reports no actor is taken as the primary owner, or `ownerId`, with one warning. The plugin now requires `IDENTITY`.
  **Upgrading:** add your Access identity, `cloudflareAccessIdentity(teamDomain, sub)`, to your entry in `access.owners[].identities`, or the console answers 403 and logs the identity to add; see the README's "Upgrading from 0.8".
- `cloudflareAccess` reports the user as `oidc:<base64url(https://<teamDomain>)>:<sub>`, named by their email, and refuses a token that names no user; `cloudflareAccessIdentity(teamDomain, sub)` writes that identity for `access.owners[].identities`.
- The Notes pane shows the signed-in owner's own notes, and any principal's through a picker (`GET api/principals`, `?principal=<id>` on the notes API). `ownerId` is no longer required and is deprecated.
- A conversation the host's registry records shows whose it is, by display name, and whether it is private or shared (`ConversationView.principal`, `visibility`).

## [0.8.0] - 2026-10-07

- List the conversations the host's registry (`CONVERSATIONS`) records beside the ones found by their directory names, under a new "Plugin conversations" section with their title and first message, and read their transcripts. A conversation from before the registry is still found by name.

## [0.7.18] - 2026-10-05

- Release in lockstep with pi-roundtable 0.7.18; no package-specific behavior changes.

## [0.7.5] - 2026-10-03

- Show a skill of any size, and add `skills.errorDetail` to show why one cannot be read.

## [0.7.4] - 2026-10-03

- Show a `channel name unavailable` detail for a channel Discord cannot name.

## [0.7.3] - 2026-10-03

- Add feature ports (notes, skills, connectors, cleanup), page presentation and routing options, and the matching console pages.

## [0.7.2] - 2026-10-02

First release published by the lockstep workflow; no changes to the package.
The `v0.7.1` tag published nothing.

## [0.7.0] - 2026-10-02

Prepared for the first npm publication.
The earlier `0.1.0` was local-only and was never published on npm.

### Changed

- Move into the pi-roundtable workspace with preserved Git history and lockstep version `0.7.0`.
  The core peer range is `>=0.7.0 <0.8.0`, and the shared `publish.yml` releases all packages from one `v*` tag.

### Added

- `webConsole(options)`: a plugin that serves a web console on a route of the host's HTTP listener, `/console` by default. The Overview pane shows the agent team, the Conversations pane lists the owner, agent, group-member (`agentgroup_<channel>_<agent>`), and outside-agent conversations stored on disk and shows each transcript (and its archives), and the Notes pane views and edits the owner's memory. The `panes` option chooses the panes.
- Live updates over a server-sent event stream: a change in the channel queue or the agent team, or a note written through the console, reaches an open page as one coalesced `changed` event.
- A `verifier` option, required: `RequestVerifier`, a function from a request to `{ admitted: true }` or `{ admitted: false, reason }`. The plugin throws when the config is loaded if it is missing, so a host never serves the console unauthenticated. `admit()` and `refuse(reason)` build the answers.
- `cloudflareAccess({ teamDomain, audience, email, keys? })`, the built-in verifier: it admits a request whose `Cf-Access-Jwt-Assertion` token is signed by the team's keys, issued by the team, addressed to the application, and carries an allowed email.
- Requests that change data must carry the console's own `Origin` (the required `origin` option); every response carries `nosniff` and a same-origin referrer policy, and the page carries a Content-Security-Policy with `frame-ancestors 'none'`.
- Options `ownerId`, `dataDir`, `mountPath`, `listener`, `title`, `relayNotes`, and `exclude`, checked when the plugin is created.
- The page ships prebuilt in `dist/` with relative URLs, so it works under any `mountPath` and an operator needs no build step. `bun run build` rebuilds it from a checkout.
- Types for the API shapes (`ConfigView`, `OverviewView`, `ConversationsView`, `TranscriptView`, `NoteView`, and the rest).
