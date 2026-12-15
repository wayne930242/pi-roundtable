# Which task turn does Stop target?

The owner presses Stop while the first request is still pending.
By the time the server finishes looking up the conversation, a second turn and its helper are running on the same link.
In the [15-step trace](checks/current-stop-witnesses/report.md#helperrace-breaks), both accept the old Stop.
Checking the assignment again did not identify the turn.

[TaskLease.tla](TaskLease.tla) compares the code at `db75ab33` (`today`), the earlier lease and recovery proposal (`proposal`), and the agreed behavior (`decided`).
Only the last design binds Stop to the submission and cancels an identified request before dispatch.
The reports are model results, not evidence that the application implements the design.

## Reproduce the checks

Run from the repository root with Bun and an offline `statechart` installation:

```sh
bun scripts/task-lease-model/check.mjs
```

The reference run used Java 17, TLC 2.19 and `statechart` from `cursor-plugins` revision `a5539b15`.
The default executable is `~/.agents/skills/statechart/scripts/statechart`.
For another installation, set `STATECHART` to the absolute executable path, `TLA2TOOLS` to the local `tla2tools.jar` and `JAVA` to the Java executable.
Use a preconfigured wrapper or set these variables before running upstream `statechart` to avoid its automatic installer.

[check.mjs](check.mjs) runs the [51 configurations](cases.mjs) in a fresh directory under `/tmp`, compares the exact sets of broken and satisfied rules, checks the family snapshots and removes the temporary files.
It rejects a missing counterexample, unchecked rule, unexpected violation, incomplete drawing, duplicate case name or family above 70,000 states.
Use `--write` to regenerate the snapshots after changing the model.
To keep the raw output for one case, run this from the repository root with the variables above:

```sh
model="$PWD/scripts/task-lease-model"
out=$(mktemp -d /tmp/task-lease.XXXXXX)
cd "$out" && "$STATECHART" "$model/TaskLease.tla" --config "$model/checks/archive/TaskLease.cfg" --view "$model/view.mjs" --out result
```

`statechart` exits 1 here because the archive trace violates `DispatchCurrent`.
The [small chart](checks/small/chart.mmd) shows an uninterrupted turn and how fresh input starts the next one.
The [view](view.mjs) merges states with the same label, so a display edit or a pending Stop may not draw an arrow.
The numbered steps in each report give the actual path.
Above 500 states the tool draws only counterexamples and writes no chart when every rule holds.

## Follow a request through the code

| Model step | Application boundary |
| --- | --- |
| `Record`, `Publish` | [Core](../../src/core/agents/task-conversation.ts#L100) judges an approval and commits the input before [startRun](../../src/core/modules/task-ledger/service.ts#L152) publishes a lease. The first message can exist without a card. Publication can commit before the handle returns. |
| `RequestStop`, `BeginStop`, `HandleStop` | The [turn and Stop buttons](../../packages/web/web/lib/task-board-writes.ts#L125) have independent busy keys. [Web](../../packages/web/src/app/task-conversations.ts#L227) accepts Stop while the turn is busy. [Core](../../src/core/agents/task-conversation.ts#L180) awaits a live lookup before stopping the [helpers](../../src/core/agents/task-helpers.ts#L79) and [runtime](../../src/core/runtime/pi-agent-runtime.ts#L345) by channel. |
| `BeginLookup`, `Dispatch` | [Web admission](../../packages/web/src/app/task-conversations.ts#L275) and [live resolution](../../src/core/agents/task-conversation.ts#L80) run again after publication. Dispatch is the invocation of [answerTask](../../src/core/agents/team-turns.ts#L154), even if a later check refuses the receipt. |
| `Archive`, `Restore`, `TakeOver` | [Archiving the agent](../../src/core/agents/team-lifecycle.ts#L283) runs outside the turn queue. [Availability changes](../../src/core/modules/task-ledger/status-flow.ts#L88) clear the lease. Restoring the same agent does not restore that lease. A rival `startRun` can replace it without changing the visible status. |
| `RegisterRuntime`, `StartHelper`, `Return` | The [runtime](../../src/core/runtime/pi-agent-runtime.ts#L255) registers after dispatch. [Stop can miss](../../src/core/runtime/steerable-run.ts#L136) before registration or after return. A helper belongs to the invoking turn. |
| `Progress`, `Finish` | [Progress](../../src/core/agents/task-run-status.ts#L24) does not block settlement. The [history transaction](../../src/core/modules/task-ledger/history-writes.ts#L145) checks the lease and commits the reply and files together. A stale failure or abort must also be rejected, even if it would write stopped over stopped. |
| `Crash`, `Reboot`, `ObserveLive` | On the original link with history loaded and no local busy flag, an [active card](../../packages/web/web/lib/task-board-model.ts#L105) hides the [composer](../../packages/web/web/components/task-detail.tsx#L357). A different host can see that same card while the runner is alive. |

### Stop before and after dispatch

`target` records the request the owner identified at the press, or `unknown`.
The model can delay delivery before the handler starts or pause it inside the lookup.
The latter trace pauses `resolveSession` in the first Stop, archives the agent, rejects the old request, restores the agent and starts a helper on the fresh turn before resuming the lookup.
An undelivered Stop can outlive the original host; a lookup running inside that process cannot.
The final check and both signals share one step.
A request id does not grant access and is not the lease.
The baseline [Stop payload](../../packages/web/web/lib/task-board-writes.ts#L187) names the assignment and link but carries no such id.

At that final check, a revoked, replaced, completed or unidentified target gets no signal and no success response.
An identified, undelivered request gets a cancellation, not a runtime acknowledgement.
`Withdraw` keeps the saved input without publishing a run; after publication, `Dispatch` refuses the cancelled request and `Finish` settles only its own lease.
A dispatched but unregistered runtime can still return a miss.
A registered runtime can acknowledge a Stop without having exited, so that acknowledgement cannot release the lease.
Renaming the agent or reporting progress does not change the target.

### Dispatch and approval

The model distinguishes revocation before publication from loss of an existing lease.
In the first case, issuing a new lease for the stale request would defeat a comparison at dispatch.
In the second, the dispatch decision must compare the exact current lease, in addition to the live assignment and revision checks.
An asynchronous read followed by another wait would not establish this ordering.

`confirmed` starts with one held operation and a positive judgment on the recorded input.
The model counts invoking that operation at dispatch, the earliest effect the guard must prevent.
A veto must neither execute nor discard it.
Fresh text does not inherit the old judgment.
Once a new human message passes admission, the [confirmation gate](../../src/core/runtime/extensions/confirmation-gate.ts#L188) releases the held action on approval or dismisses it without execution on a [non-confirming reply](../../src/core/runtime/extensions/confirmation-gate.test.ts#L92).
A generated handoff is not an answer and leaves a held action alone.

### Recovery after a confirmed exit

`lost` records which runner actually exited in the modeled execution.
`Inspect` can obtain independent proof about that runner, no proof, or a report about an unrelated process.
The recovery decision reads `proof`, never `lost` or the Stop result.
A live or suspended origin and a dead origin with no proof can all give the observer an empty runtime map and a missed Stop.

`Refresh` compares the lease and active status again at the write.
A replacement can arrive before that write, or after recovery but before a second attempt using the old evidence.
`LateStatus` exercises the [ledger update](../../src/core/modules/task-ledger/status-flow.ts#L38) that can leave a matching lease on a waiting or blocked card.
None of those cases authorizes a write.
For a confirmed exit with a matching active lease, `edit` means stopping the card in its original position and updating the same private message.
The owner can type on the same link without first trying Stop, and only a new submission can run.

## Family results

Every configuration checks the same 22 safety rules.
The baseline families keep archive and takeover after publication to reproduce the original test boundaries.
The archive cases pause `startRun` after the card commits; the takeover case pauses the revision read after the live session lookup.
`Before` adds both races between recording and publication in the full design and its five single omissions.

| Configuration | Violated safety rules |
| --- | --- |
| [small](checks/small/report.md), [controls](checks/controls/report.md) | None |
| [archive](checks/archive/report.md), [archive-handoff](checks/archive-handoff/report.md), [takeover](checks/takeover/report.md) | `DispatchCurrent` |
| [archive-confirmed](checks/archive-confirmed/report.md) | `DispatchCurrent`, `HeldDisposition` |
| [restart](checks/restart/report.md) | `NoStrandedCard` |
| [current](checks/current/report.md) | `DispatchCurrent`, `NoStrandedCard`, `CancelPending`, `StopBound`, `HelperBound` |
| [current-stop-witnesses](checks/current-stop-witnesses/report.md) | `DispatchCurrent`, `CancelPending`, `StopBound`, `HelperBound` |
| [proposed](checks/proposed/report.md): only the earlier lease and recovery checks | `CancelPending`, `StopBound`, `HelperBound` |
| [decided](checks/decided/report.md) and [decided-handoff](checks/decided-handoff/report.md), 23,536 states each | None |
| [decided-confirmed](checks/decided-confirmed/report.md), 41,217 states | None |
| [without-bind](checks/without-bind/report.md) | `StopBound`, `HelperBound` |
| [without-cancel](checks/without-cancel/report.md) | `CancelPending` |
| [without-prepublish](checks/without-prepublish/report.md), [without-veto](checks/without-veto/report.md) | `DispatchCurrent` |
| [without-recovery](checks/without-recovery/report.md) | `NoStrandedCard` |

## Reachability and deliberate faults

The checker also requires 43 concrete paths.
Each witness negates a reachable outcome so TLC must break it.
In `current-stop-witnesses`, `EarlyStop` and `MissThenRun` show a miss before publication followed by dispatch.
`DelayedStop` follows a Stop into the next turn and `HelperRace` pauses the handler itself until a fresh helper is running.
In `restart`, `StrandedAfterMiss` retains the original eight-step path with Stop, even though the failure also occurs without it.

| Control configuration | Required paths, with no safety violations |
| --- | --- |
| `stop-controls` | Cancellation on either side of publication, an unknown id, a late or unregistered target, a fresh answer, a delayed lookup with a fresh helper, a valid Stop after progress and renaming, and dispatch after renaming. |
| `dispatch-controls` | Rejection of stale abort, failure, reply and progress, including old progress reaching a fresh turn; a restored assignment refuses the old invocation and accepts fresh input. |
| [approval-controls](checks/approval-controls/report.md) | Veto and cancellation preserve the held action. Approval can release it once. A fresh refusal dismisses it without execution and the turn can settle idle. |
| [restart-stop-controls](checks/restart-stop-controls/report.md) | Exit verification and recovery overtake a Stop in transit. When it arrives, the fresh parent and helper keep running. |
| `restart-controls` | Loss before publication, in the runtime and before commit; restart after commit; waiting, blocked, live and unknown cases; recovery with or without a missed Stop, both replacement orders, repeat recovery and a fresh answer. |

| Deliberate fault | Required violations |
| --- | --- |
| `veto-handoff`, `veto-confirmed` | Both break `DispatchCurrent`; the latter also breaks `HeldDisposition`. |
| `earlyCheck`, `restartChannel` | `StopBound`, `HelperBound` for checking only before a wait or falling back to the channel after recovery |
| `channelHelper` | `HelperBound` |
| `runCancelled`, `forgetInput` | The first breaks `NoCancelledRun` and `HeldDisposition`; the second breaks `KeepInput`. |
| `dropHeld`, `ignoreDecline`, `reuseApproval` | `HeldDisposition` |
| `skipRevision`, `grantHandoff` | `LiveRevision`, `KeepApproval`, respectively |
| `rejectLabel`, `cancelOnMiss` | `NoFalseVeto` |
| `falseAck` | `StopBound`, `HonestStop`, `StoppedNoReply` |
| `ignoreStop`, `trustAck` | `StoppedNoReply`, `AckNotExit`, respectively |
| `pinDisplay` | `HelperBound`, `HonestStop` |
| `skipSettlementFence` | `ReplyAndFilesCurrent`, `SettlementFenced`, `ProtectReplacement` |
| `finishWithoutLease`, `lateProgress` | `SettlementFenced`, `ProgressFenced`, respectively |
| `replay`, `duplicate` | `NoReplay` |
| `sweep` | `PreserveSettled`, `NoUnsafeRecovery` |
| `trustAbsence`, `wrongRunner`, `skipCompare` | `NoUnsafeRecovery` |
| `repost` | `EditInPlace` |

## Limits

The model fixes one authorized owner, one open task, one assignment and one agent generation.
It allows two submissions, one representative helper at a time, one rival publisher, one archive and restore, one loss or live observation and one repeated recovery attempt.
Only the first submission can lose its host.
The next submission retains any Stop in transit but no longer needs the first runner's exit evidence.
One outstanding progress update represents a delayed write; the model omits sequence numbers.
Running and tool use share one active label; writing is a separate active label.
The model assumes a unique runner association per lease and does not implement a failure detector.
It checks the requested in-place edit, not delivery, database locks, actual message ids or client rendering.
It does not test login, permissions, origin checks, tool filtering, task reassignment, task closure, crash durability of in-memory approvals or rollback of external effects.
A crash can occur between steps, not inside a committed write.
`CHECK_DEADLOCK FALSE` permits every prefix and makes no promise that evidence arrives, a handler runs or a turn eventually finishes.
