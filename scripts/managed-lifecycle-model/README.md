# Can this host stop the approved call?

At `bb2d9308`, two Pi runtimes can see the same decision in PostgreSQL.
Only the runtime that queued the work holds its abort controller.
In [this eight-step trace](checks/today-fence/report.md#nostartafterack-breaks), the peer returned `stopping` **before** the tool started, yet the tool still ran once and reported success.
The other failure needed only one runtime: [after a restart](checks/today-direct/report.md), direct approval could consume both connections in the [documented minimum pool](../../docs/plugins.md#one-decision-for-one-registered-tool-call-managedapprovals) and wait for a third.

The current runtime accepts Stop on an approved call only at the instance that holds its signal.
On a two-connection pool the transaction that approves the call also takes its queue lock, leaving the other connection available for lookups.
The original configuration names remain stable: `today` means `bb2d9308`, and `proposal` with all fixes means the current implementation.
The [small chart](checks/small/chart.mmd) shows one owner, one published operation, no injected failures and at most one Stop.
The decision receipt says which choice won, not whether a tool ran.
A Stop can cancel an open decision, fence a queued job, or ask a running invocation to abort.
Once the tool starts, neither a signal nor the final word `stopped` establishes that an external effect was reversed.
A result already available when Stop wins the database lock can still settle as `succeeded`.
The chart merges bookkeeping steps with the same label, including ticket transfer, dequeue and the final read; the numbered reports retain those steps.
In the peer charts a target or refusal mark records a past observation, not a fresh control on a terminal row.
A success saved after Stop may be a tool result that was ready before Stop or, on a peer path, a result that arrived without a signal.

## Reproduce

Run from the root with installed dependencies, Bun 1.4.4, PostgreSQL binaries (`PG_BIN` or `PATH`), Java 17 and an offline `statechart` installation.
`STATECHART` defaults to `~/.agents/skills/statechart/scripts/statechart`; set `TLA2TOOLS` to the local jar unless it sits two directories above the installed wrapper directory.
Set `JAVA` if `java` on `PATH` is not Java 17.
Set `EVIDENCE` to an existing absolute directory outside the checkout to keep the exact TLC commands, temporary specs, output and logs.

```sh
bun scripts/managed-lifecycle-model/check.mjs --size
bun scripts/managed-lifecycle-model/check.mjs
bun scripts/managed-lifecycle-model/replay.mjs --strict
bun scripts/managed-lifecycle-model/replay.mjs --baseline
```

`--size` first exhausts each graph with plain TLC and no invariants (one worker, no states left, at most 70,000 distinct states).
The second command checks the exact held and broken rule sets, exit codes, witnesses, negative controls and snapshots; `--write` regenerates snapshots after all cases match.
Above 500 states `statechart` draws only failing paths and emits no chart when all rules hold.
`--strict` (also the default) checks the current checkout against all six required outcomes and their controls.
`--baseline` needs Git history through `9632959d`, the reviewed tests on top of `bb2d9308`.
It extracts that revision into a temporary directory and requires the six original failures and passing controls.

[The driver](replay.mjs) copies the checkout's `src` and test preload into a temporary directory, links installed dependencies and clears the test database URL before starting Bun.
Only the historical copy needs changes to the testing helpers to set pool capacity and expose the existing runtime constructor, scratch database URL and `conversationOf` port.
[The probes](probes.mjs) run the real managed APIs, Pi gate, registered tool, channel queue and PostgreSQL transactions.
The original turn uses the fixture's local scripted model; the tool records a local effect rather than contacting an external service.
The peer is another live runtime in the same process with its own registrations and controller map, the same pool and session files, not another physical machine.
Both modes run three test files: [managed approvals](../../src/core/runtime/managed-approvals.test.ts), [races](../../src/core/runtime/managed-races.test.ts) and [operation store](../../src/core/runtime/approval-operation-store.test.ts).
They cover deferred commit rejection, a lost claim reply after real commit, lost settlement, orphan reads, reissue, withdrawal, duplicate and competing answers, independent permissions and the exact request after a lock wait.

The current run also includes [transaction ownership and overlapping Stop tests](../../src/core/runtime/managed-ownership.test.ts).
They pause a cold reader until a second runtime has located the card it wants to approve.
A query on the other connection checks the reader's backend PID and transaction ID in `pg_locks`, then does the same for the approval.
Both transactions use the same backend in sequence, and the queue lock belongs to that backend.
A separate test disconnects a backend holding three pins and leaves one of the three calls for the queue itself to reconcile.

## Six replays against the historical baseline

| Family and shortest failing paths | Observed baseline | Passing control |
| --- | --- | --- |
| [today-direct](checks/today-direct/report.md), 4 steps | After restart, the reserved backend and the transaction leave no slot for `PendingConfirmationStore.load`. PostgreSQL returns `25P03`; the card stays open with zero effects. | Three connections: one queued decision, one effect. |
| [today-sibling](checks/today-sibling/report.md), 3 | A waits in the queue. The peer reads B and lists cards. A database-backed conversation lookup blocks; detail fails with `25P03` and the list omits B. | Four connections: detail and list show B; A still executes once after release. |
| [today-readers](checks/today-readers/report.md), 5 | Two cold reads lock distinct cards. Both transactions wait on one shared gate load and time out. No lease required. | Three connections: both return open. |
| [today-queued](checks/today-queued/report.md), 3 and 4 | The peer offers Stop and returns `stopped`. The database fence prevents execution, but the queue signal stays live. | The owner also prevents execution and aborts the exact signal. |
| [today-fence](checks/today-fence/report.md), 6, 7 and 8 | Pause the last approver lookup after the effect transaction. The peer returns `stopping` without a signal. Resume: one new effect, `succeeded`. | Owner signals before resume: zero effects, `stopped`. |
| [today-running](checks/today-running/report.md), 7 and 8 | With one effect in progress the peer returns `stopping`, the tool signal stays live, final `succeeded`. | Owner aborts, final `stopped`, still one effect. |

A separate observer reads `pg_stat_activity` while a nested query is outstanding.
For two cold readers it waits until both have reached the session lookup, matches each backend PID and transaction start time against the two admissions, and checks that exactly one shared load ran.
The observer never holds up either reader.
The two-slot failures require the observed backend occupancy and the actual PostgreSQL idle-transaction timeout (`1400ms`), not a slow promise or a test timeout.
The timeout breaks the wait for cleanup; it is not part of the modeled solution.
An additional two-slot control releases a delayed in-memory lookup and gets one effect.
On the baseline, `read`, `control` and a duplicate `decide` exposed the same target in all three peer cases.
Retrying Stop did not change its timestamp, and the owner lost its control.
The current peer returns no target or positive Stop receipt, the owner's control remains usable, and the invocation can still finish.
Only an exact request with current read and Stop rights can trigger the optional unavailability notice.
The owner binds the controller before the decision commits, but enqueues only on a confirmed commit.
The overlap tests delay the first Stop's commit response until a second request returns.
Even if the queued row already says `stopped`, the owner signals before replying and a peer cannot acknowledge Stop while the queue still holds the lock.
The [terminal ownership checks](../terminal-ownership-model/README.md) cover release after that signal: a waiting call can now release its own lock before the preceding turn finishes.
A fresh authorized retry can then read the original Stop receipt on either runtime.
No remote transport was implemented or tested.

## What TLC checked

[Cases and constants](cases.mjs) generate every configuration under `checks/`.
`CHECK_DEADLOCK FALSE` permits terminal states; `NoPoolStall` and `NoStranded` separately inspect `ENABLED Next`.
Each internal step advances a bounded request or consumes a one-shot event; no retry loop, fairness promise or state constraint forces progress.
An enabled but unscheduled query is not a pool stall.

| Configurations | Result and scope |
| --- | --- |
| `today-{direct,sibling,readers}` | `NoPoolStall` fails; `LivePin` holds. |
| `room-{direct,sibling,readers}`, `proposal-{direct,sibling,readers}` | Both capacity rules hold with extra slots (3, 4, 3) or with the proposed two-slot discipline. |
| `today-{queued,fence,running}` | `NoForeignTarget` and `NoForeignAck` fail in all three windows, `SignalDelivered` in the last two, `NoStartAfterAck` only at the fence. Other lifecycle rules hold. |
| `proposal-{queued,fence,running}`, `small` | All lifecycle rules hold with the owner check and early handle binding. |
| `{today,proposal}-{owner,restart,loss}` | All lifecycle rules hold for an owner Stop at any step, then additionally failures and one crash, then additionally one independent loss of the lease. |
| `identity` | All identity rules hold with one predecessor and one possible successor. |
| `without-{reuse,lane,self,owner,bind}` | Each removal breaks a rule; see below. |
| `witness-{capacity,stop,commit,loss,peer,identity}` | All safety rules hold. Each deliberately negated reachability goal breaks; these are examples, not defects. |
| `negative-*` | Each synthetic fault breaks its named rule. These run without committed snapshots and never count as runtime failures. |

[Capacity](Capacity.tla) follows [reservation and reconciliation](../../src/core/runtime/managed-leases.ts), [locked reads](../../src/core/runtime/managed-approvals.ts) and [session restoration](../../src/core/runtime/managed-session.ts).
The runtime reuses a pinned backend for one transaction at a time, bounds concurrent managed reservations per pool to leave one ordinary slot, and recognizes its own live pins.
Remove [reuse](checks/without-reuse/report.md) and a cold approval stalls; remove the [lane bound](checks/without-lane/report.md) and two reads stall.
Remove the [self check](checks/without-self/report.md) and a status read can report a live job orphaned: the PostgreSQL control verifies that another backend cannot take a live advisory lock but its holder can reacquire it.
[Reachable examples](checks/witness-capacity/report.md) include a runnable query, two completed reads while a job remains queued, and a fully drained pool.

[Lifecycle](Lifecycle.tla) separates the [decision and one-use claim](../../src/core/runtime/approval-operation-store.ts), [dispatch and effect transactions](../../src/core/runtime/managed-dispatch.ts), [last policy lookup](../../src/core/runtime/extensions/exact-held.ts) and [local abort](../../src/core/runtime/managed-controls.ts).
Remove the [owner check](checks/without-owner/report.md) and all four peer failures return; remove [binding before exposing the commit](checks/without-bind/report.md) and the owner check refuses a valid local Stop before the queue attaches (`OwnerReachable`).
`SignalDelivered` concerns a `stopping` receipt while a handle still exists; `NoStartAfterAck` starts at the response, not at the database write.
Even the owner can start the first effect after the Stop write but before the signal and reply if the last database check already passed.
[Stop witnesses](checks/witness-stop/report.md) distinguish a pre-attachment Stop, a skipped effect, a retained effect and a completed result.
[Peer refusal](checks/witness-peer/report.md) still permits success.
`OneCall`, `KnownCommit`, `NoReconstruction`, `SameDecision` and `ReportTruth` check invocation count, positive claim confirmation, no ticket from an unknown result, the stored and returned winner, and evidence for success.
`NoReconstruction` also freezes the call count at process loss and forbids a new ticket, handle, lease or active executor for this occurrence, even if a retry rewrites the phase.
`SameDecision` requires the first answer and each returned retry to include the winner; cancellation before a decision has no winner.
`RecoveryResult` records what the dispatcher knew before reconciliation, requires `unknown` even when the committed claim reply was lost, and preserves a settled result across restart.
`NoStranded` rejects a live row with no runnable step.
[Commit witnesses](checks/witness-commit/report.md) include rollback, uncertain commit, lost answer and restart on both sides of dispatch.
[Lease loss](checks/witness-loss/report.md) alone does not kill a process: an unknown outcome can coexist with the original running tool.
That trace is not a second execution or a guarantee that the old invocation stops.
The two lease-loss controls disconnect only the PostgreSQL backend holding the exact advisory lock in a newly created scratch database, once while the job waits and once inside the tool.
The peer reads the receipt and repeats the decision before the owner restarts; after restart the same decision must still produce no new effect.

[Identity](Identity.tla) abstracts [independent source proof](../../src/core/runtime/managed-authority.ts), the locked request recheck and explicit reissue.
`DecisionRights` and `StopRights` separate a decision-only actor, a Stop-only actor, both, neither and lost read access.
`ExactStop`, `ExactAnswer` and `LockedRequest` compare the emitted command with the reference, generation, control and decision request, never a room's latest work.
`FreshGrant`, `OriginalExpiry` and `UndispatchedOnly` require a new unapproved occurrence under the original deadline, never a replacement for a dispatched job.
`FreshIdentity` checks the reference, generation, control and eventual request and invocation IDs against an independent issue count, not against the new row's own choice of identifiers.
The [database constraints](../../src/core/runtime/approval-migration.ts) enforce uniqueness within each identifier type, including decision request IDs supplied by callers.
[Examples](checks/witness-identity/report.md) include revocation, an updated request under lock and an old Stop returning the original receipt while the successor runs.
The Pi replay pauses that first Stop before admission, lets another Stop cancel the card, reissues and starts the successor, then releases the first Stop and checks both the old receipt and the successor's live signal.

## Limits

The three models are separate, not a product of all failures.
Capacity bounds one pool to two callers, one pinned job and one extra query at a time per callback; it collapses successive lookups and a queued job's remaining transactions, and omits simultaneous independent reservations, unrelated pool consumers, arbitrary plugin dependencies, and database lock cycles outside the named rows.
It does not interleave a new approval reservation with a read that already holds a connection.
The real late-reservation test covers this ordering separately.
Lifecycle has one approval or decline, one competing press, one changing Stop and one optional target observation; each peer window fixes where the peer enters, without combining that peer with the restart family.
The repeat reads the winner; overlapping repeated Stop replies, arbitrary network delay, the precise gap between an irreversible external action and its return, and an atomic fence against starting after lease loss are not proved.
The model assumes the original executor does not create a second invocation on its own.
Identity assumes one eligible durable source with proof bits supplied by the host; it does not decide who should have those rights, enumerate provider rules, or model actual time passing, expiry, publication or native grace.
These checks do not cover Web or native adapters, real provider side effects, or delivery across processes.
