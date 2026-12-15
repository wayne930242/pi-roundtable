# When may a task turn run or finish?

The ledger can reject a reply after the runtime has already received a revoked turn.
The [archive trace](checks/archive/report.md) isolates that gap: the owner restores the same agent before the final lookup, so the assignment still matches but the lease is gone.
A separate [restart trace](checks/restart/report.md) leaves the owner with a working card and only a Stop button that returns false.
These are counterexamples in a bounded model of `db75ab33`, not application test results.

## Reproduce the checks

From the repository root, with Bun and an offline `statechart` installation:

```sh
bun scripts/task-lease-model/check.mjs
```

The reference run used Java 17, TLC 2.19 and the `statechart` script from `cursor-plugins` revision `a5539b15`.
The default executable is `~/.agents/skills/statechart/scripts/statechart`.
For another installation, set `STATECHART` to the absolute executable path, `TLA2TOOLS` to the local `tla2tools.jar` and `JAVA` to the Java executable.
Use a preconfigured wrapper or set these variables before running upstream `statechart` to avoid its automatic installer.

[check.mjs](check.mjs) runs [each configuration](cases.mjs) in a new directory under `/tmp`, checks the exact sets of broken and satisfied rules, compares the family snapshots and removes the temporary files.
A missing expected counterexample, unchecked rule, unexpected violation, incomplete drawing or tool error fails the command.
Use `--write` to regenerate the family snapshots after changing the model.
To inspect one family with its raw TLC output, run this from the repository root with the variables above:

```sh
model="$PWD/scripts/task-lease-model"
out=$(mktemp -d /tmp/task-lease.XXXXXX)
cd "$out" && "$STATECHART" "$model/TaskLease.tla" --config "$model/checks/archive/TaskLease.cfg" --view "$model/view.mjs" --out result
```

`statechart` exits 1 for this example because the archive trace violates `DispatchCurrent`.
The [small chart](checks/small/chart.mmd) draws the whole uninterrupted turn.
The [view](view.mjs) merges states with the same label, including some in-flight Stop requests and archived states.
Steps within one label, such as a display edit, need not draw an arrow; follow a report's numbered steps for an actual path.
Above 500 states the tool draws only counterexamples and writes no chart if every rule holds.

## What the model checks

The task owner needs the original conversation link to accept new input without replaying the previous request.
[TaskLease.tla](TaskLease.tla) fixes one authorized owner, an open task, its current assignment and a permanent non-coordinator agent of one generation.
Each local run gets a different lease; `other` denotes a separate live publisher, not a second submission past the same Web instance's busy check.
The model allows one archive and restore, one rival, one process loss, one Stop request per process on the first turn, and one fresh turn after a stop.

| Action | Boundary in the application |
| --- | --- |
| `Record`, `Publish` | [Web admission](../../packages/web/src/app/task-conversations.ts#L227) separates Stop from the busy check. [Core](../../src/core/agents/task-conversation.ts#L121) records the request before [startRun](../../src/core/modules/task-ledger/service.ts#L152) commits a new lease. The publication notification can yield before the handle returns. |
| `BeginLookup`, `Dispatch` | The [Web revision check](../../packages/web/src/app/task-conversations.ts#L275) and [live resolution](../../src/core/agents/task-conversation.ts#L80) run again after publication. Dispatch means invoking `answerTask`, including a [handoff or an already approved message](../../src/core/agents/team-turns.ts#L141). The [final veto and invocation](../../src/core/agents/task-conversation.ts#L139) share one step. |
| `Archive`, `Restore`, `Relabel`, `EditTask` | [Archive runs outside the turn queue](../../src/core/agents/team-lifecycle.ts#L283). [Availability changes](../../src/core/agents/agent-store.ts#L331) [project onto current cards](../../src/core/modules/task-ledger/status-store.ts#L103) and [clear their leases](../../src/core/modules/task-ledger/status-flow.ts#L88). A display edit can force a lookup retry but leaves the lease intact. An actual task edit changes the revision the Web request saw. |
| `TakeOver` | A second [startRun](../../src/core/modules/task-ledger/service.ts#L152) can replace a lease without a visible status change. The [history test](../../src/core/agents/task-run-history.test.ts#L238) uses that operation. |
| `RequestStop`, `HandleStop`, `RegisterRuntime`, `Return` | [Stop](../../src/core/agents/task-conversation.ts#L180) targets a local channel. The [runtime](../../src/core/runtime/pi-agent-runtime.ts#L255) registers after dispatch. [Stop returns false](../../src/core/runtime/pi-agent-runtime.ts#L345) before registration or [after completion](../../src/core/runtime/steerable-run.ts#L136). Acknowledgement means the runtime accepted the abort, not that the card has settled. |
| `Finish` | [Result handling](../../src/core/agents/task-run-status.ts#L51) finishes a refusal or failure as blocked and an acknowledged abort as stopped. A successful [history transaction](../../src/core/modules/task-ledger/history-writes.ts#L145) checks the lease and writes the reply and its files together. [Every stale finish](../../src/core/modules/task-ledger/status.test.ts#L524) must be rejected without changing the card or lease, even if it would write stopped over stopped. |
| `Crash`, `Reboot`, `Inspect`, `Refresh` | The [restart test](../../src/core/modules/task-ledger/status.test.ts#L660) retains the card. With history loaded and no local busy flag, [active statuses](../../packages/web/web/lib/task-board-model.ts#L105) hide the [composer](../../packages/web/web/components/task-detail.tsx#L357). On an active card the owner tries Stop first. Inspection adds external knowledge for the comparison; today a refresh just rereads the card. |

### A delayed Stop can reach fresh input

The [turn](../../packages/web/web/lib/task-board-writes.ts#L125) and [Stop](../../packages/web/web/lib/task-board-writes.ts#L187) use separate busy keys.
The [turn key](../../packages/web/web/lib/task-board-model.ts#L180) makes Stop available even before publication.
When the first request ends and the card is stopped, an outstanding Stop does not prevent the owner from sending fresh input.
The Stop request identifies the assignment and conversation, not the lease.
In the [13-step trace](checks/current-stop-witnesses/report.md), the new runtime accepts the earlier Stop after archive and restore.
Both proposals below retain this channel behavior; the witness records what can happen without deciding which turn Stop should target.

## Two independent proposals

`ExactVeto` requires the published lease to match at dispatch, in addition to the existing live checks.
This assumes the comparison and dispatch have one effective instant; a database read followed by another await would not establish that guarantee.
`Recover` changes the card to stopped only when the exact lease of a confirmed dead runner still owns an active card at the write.
A replacement can arrive between inspection and that write.

`lost` records which lease actually lost its runner in the model.
`proof` is either unknown or independent confirmation of that particular loss.
The current ledger has no durable runner identity or failure detector; neither an empty local runtime map nor a failed Stop supplies proof.
`NoStrandedCard` checks that after the recovery opportunity with such proof, fresh input is enabled on the same link and the old lease is gone.
It does not promise that proof will arrive or the owner will act.

## Family results

Every configuration checks the same thirteen safety rules.
Takeover produces a shorter dispatch trace than archive and restore, so the archive configurations disable the rival to expose the other cause.

| Configuration | States | Violations (shortest steps) |
| --- | ---: | --- |
| [small](checks/small/report.md) | 8 | None |
| [archive](checks/archive/report.md), [archive-handoff](checks/archive-handoff/report.md), [archive-confirmed](checks/archive-confirmed/report.md) | 41 each | `DispatchCurrent` (6) |
| [takeover](checks/takeover/report.md) | 15 | `DispatchCurrent` (5) |
| [restart](checks/restart/report.md) | 85 | `NoStrandedCard` (8) |
| [controls](checks/controls/report.md): Stop, edits and outcomes | 190 | None |
| [current](checks/current/report.md): all actors | 2,322 | `DispatchCurrent` (5), `NoStrandedCard` (8) |
| [current-stop-witnesses](checks/current-stop-witnesses/report.md) | 226 | `DispatchCurrent` (6); two observations, `EarlyStop` (3) and `DelayedStop` (13) |
| [proposed](checks/proposed/report.md), [proposed-handoff](checks/proposed-handoff/report.md), [proposed-confirmed](checks/proposed-confirmed/report.md) | 2,374 / 2,384 / 2,374 | None |
| [without-veto](checks/without-veto/report.md) | 2,346 | `DispatchCurrent` (5) |
| [without-recovery](checks/without-recovery/report.md) | 2,350 | `NoStrandedCard` (8) |

## Controls and limits

`EarlyStop` and `DelayedStop` are negated reachability checks, not safety rules.
Each must break: the trace must exist.
The `witnesses` configuration checks both on the proposal and adds fourteen more.
They cover dispatch after a missed Stop or a label edit, rejection of stale dispatch, reply and abort attempts, fresh replies after restoration or recovery, process loss before publication, during execution and before commit, restart after commit, and preservation of waiting, blocked and remotely active cards.

| Deliberate fault | Required violations |
| --- | --- |
| `skipRevision`, `grantHandoff` | `LiveRevision`, `KeepApproval`, respectively |
| `rejectLabel`, `cancelOnMiss` | `NoFalseVeto` for each |
| `falseAck` | `HonestStop` before registration; `StoppedNoReply` if Stop falsely succeeds after the runtime returned |
| `ignoreStop` | `StoppedNoReply` |
| `skipSettlementFence` | `ReplyAndFilesCurrent`, `SettlementFenced`, `ProtectReplacement` |
| `finishWithoutLease` | `SettlementFenced` for a stale finish without a reply or a rival |
| `replay` | `NoReplay` |
| `sweep` | `PreserveSettled` |
| `trustAbsence`, `skipCompare` | `NoUnsafeRecovery` for unknown ownership and for a later replacement, respectively |

The model collapses running, tool use and writing into one active status.
It treats approval as an input already checked by the application and groups the reply and files into one transaction.
It does not check credentials, approval persistence, tool side effects, the SQL locking protocol, progress sequence numbers, snapshot delivery, task reassignment or task archive and reopen.
Waiting and blocked refer to committed card statuses, not uncommitted runtime state.
A process may disappear between steps, not inside a committed write.
Stopping at any prefix is allowed (`CHECK_DEADLOCK FALSE`); the reports make no fairness or eventual-completion claim.
