# Who releases an approved call?

At `a2660e93`, the owner can return `stopped` and the queue can receive the abort, yet the call still holds its PostgreSQL advisory lock.
A second runtime repeats the exact Stop and gets an unavailable notice instead of the receipt.
The receipt becomes available when an unrelated turn finishes.
Two more races concern the native prompt: a discarded origin can close a prompt that still accepts approval, and a reader can cause a confirmed decline to lose its callback.
These are observations of the unchanged runtime.
The proposed rules below have only been checked in bounded models.

## Reproduce

Run from the repository root with installed dependencies, Bun 1.4.4, PostgreSQL binaries on `PATH` or in `PG_BIN`, Java 17 and a local offline `statechart` installation with TLC 2.19.
`STATECHART` defaults to `~/.agents/skills/statechart/scripts/statechart`; set `TLA2TOOLS` to the local jar if it is not two levels above the real wrapper directory.
`JAVA` selects the Java executable.
An optional `EVIDENCE` directory outside the checkout keeps raw configurations, commands and logs for the model runs.

```sh
bun scripts/terminal-ownership-model/check.mjs --size
bun scripts/terminal-ownership-model/check.mjs
bun scripts/terminal-ownership-model/replay.mjs
bun scripts/terminal-ownership-model/replay.mjs --strict
```

The [driver](replay.mjs) copies `src`, the test preload and [probes](probes.mjs) to a temporary directory, links installed dependencies and clears the database URL.
[Probe helpers](fixtures.mjs) require a loopback test server.
The [Pi fixture](../../src/core/testing/managed-fixture.ts) supplies a scripted local model, a registered tool that records local effects, and native callbacks that record publication and close events.
The runtime, channel queue, gate, SQL transactions and locks are real.
A peer is a second runtime in the same process with its own controllers and the same pool and session files.
The default replay requires all 14 observed failures, 14 paired controls, six other checks and the existing [ownership](../../src/core/runtime/managed-ownership.test.ts) and [projection](../../src/core/runtime/managed-projection.test.ts) tests to match the baseline (62 passes, no skips).
`--strict` instead requires the proposed outcomes: **48 pass and 14 fail** on this revision.
Each failing assertion names the row below; one cause can have several test cases.

## What failed on the runtime

| Strict assertion | Observation | Control |
| --- | --- | --- |
| `default` | Block the default queue, approve A and stop it locally. With two pool slots the peer can still read and list B, but sees one pin for A, no Stop receipt and one notice. | Release the queue before retrying: zero pins, the identical receipt and no notice. |
| `stop`, `withdraw`, `expiry`, `reset` | An adapter queues on the same channel and exposes the signal. It is aborted in every case. The respective rows are `stopped`, `withdrawn`, `expired`, `stale`, all undispatched with one pin. | Resume the queue before measuring: the same rows and signals with zero pins. No late effect in either ordering. |
| `early` | Hold the approval commit reply. Stop before queue attachment, resume the reply and observe an already aborted signal with one pin. | Resume the blocked turn before measuring: zero pins. |
| `discard`, `batch` | Discard during the refresh after `published`. Each prompt closes once, yet the same reference and generation remain listed. Approve one card, then dispose: one effect and two closes per prompt. | Discard after `commit()` resolves: zero premature closes, one effect and one close per prompt. |
| `fresh`, `dispose` | Reset the session or dispose the runtime during that refresh: two closes, no visible card or effect. | After publication returns: one close, no visible card or effect. |
| `sibling` | Withdraw the second prompt before committing the pair. Discard during refresh: one close for the live prompt and two for its sibling before approval, two each by the end. | Discard after refresh: only the withdrawn sibling has closed before approval; both close once in total. |
| `pending` | Withdraw the second prompt, then discard after the live row commits but before its reply. Neither prompt gets a key. The live row becomes `withdrawn`; the second prompt closes twice. | Discard the same pair before committing: no row or key, one close each. |
| `decline`, `retry` | During a successful decline's delayed commit reply, read the receipt or repeat the decline. Native close aborts its own withdrawal signal. The writer returns `declined`, but its callback count stays at zero. | Let the reply arrive first. The writer calls back once and later duplicates, including an opposite decision, add nothing. |

The queue probes match both halves of the operation's advisory lock in `pg_locks`, not an idle count or a global lock total.
They hold the blocker through the measurement and let the actual expiry timer close the prompt.
Only after releasing the blocker do they wait for the same advisory lock in a separate transaction, since queue drain can precede the adapter's cleanup.
The overlap check delays a real Stop commit reply: a peer cannot acknowledge the committed row before signal delivery, while a local retry signals before returning.
A running tool retains its pin until settlement and leaves one effect even after Stop.
Deferred foreign keys force PostgreSQL to reject publication and decline at commit (`23503`); neither case notifies.
Discard before publication assigns no keys, Stop never notifies, and a read whose close does not abort withdrawal preserves the callback.

## What the proposal changes in the models

[Waiting](Waiting.tla) starts inside the approval transaction after [binding the controller and pin](../../src/core/runtime/managed-controls.ts).
[Stop](../../src/core/runtime/managed-approvals.ts) can commit before the writer receives its reply, even before the approved ticket attaches.
Today [dispatch](../../src/core/runtime/managed-dispatch.ts) retires a waiting job on disposal or when the queue returns.
The proposal also lets the owner retire a terminal, signalled wait independently of that return, including an already aborted ticket at attachment.
`Independent` asks whether the pin is gone when no local attachment, delivery, reply or retirement step remains, without counting progress by the unrelated turn.
`TerminalReceipt` tests a fresh authorized retry at that point, not a deadline for unlocking or a promise about every overlapping request.
`PinUntilAbort`, `SignalFirst` and `NoEarlyReceipt` distinguish the committed row from actual notification.
`KeepRunning`, `NoLateEffect`, `NoRejectedPin` and `NoSpeculation` protect the started job, the late queue callback and the two rollback paths.

[Handoff](Handoff.tla) follows the [origin's staged calls](../../src/core/runtime/managed-origin.ts), the copy passed to publication, and the watches bound before the refresh.
The proposal removes each transferred or already released prompt from the origin's cleanup responsibility and prevents a delayed publication reply from closing a discarded sibling again.
`Exclusive` checks for two owners even before any close.
`PublishedOnce`, `NoFailedGrant` and `LiveSibling` check which keys and cards survive; `OneClose` and `AllReleased` check close counts, the latter when no modeled action remains.
`NoClosedOffer` and `NoClosedEffect` test the list and the subsequent invocation separately.
Discard after transfer is not cancellation: the remaining watch owns the still-open prompt.

[Decline](Decline.tla) separates the committed row, an observation that removes its watch, and the writer receiving confirmation.
Today the writer checks the captured native signal again after close can have aborted it.
The proposal distinguishes that cleanup from a genuine withdrawal, retaining the callback for the authorized, confirmed writer only.
`ConfirmedCallback`, `WriterOnly` and `AtMostOne` check presence, timing and multiplicity; `SingleRelease` checks native cleanup and `SameReceipt` the returned outcome.
A callback invocation is not proof of external delivery.

## Configuration results

[Cases](cases.mjs) generate every configuration.
In `--size` mode the [checker](check.mjs) runs plain TLC with one worker and no invariants.
Each configuration must exhaust its queue within 70,000 distinct states.
The normal run compares every held and broken rule, exit status, report, chart and configuration, rejecting unchecked rules and stale files.
`--write` regenerates the non-mutant snapshots only after all outcomes match.
The [view](view.mjs) labels the steps; the small charts each stay below 20 arrows.

| Configuration | Result |
| --- | --- |
| [small-queue](checks/small-queue/chart.mmd), [small-handoff](checks/small-handoff/chart.mmd), [small-decline](checks/small-decline/chart.mmd) | One successful example per family, with no injected failures. All rules hold. |
| [today-stop](checks/today-stop/report.md) | `Independent` and `TerminalReceipt` break in five and six steps respectively. |
| [today-withdraw](checks/today-withdraw/report.md), [today-expiry](checks/today-expiry/report.md), [today-reset](checks/today-reset/report.md) | `Independent` breaks in four, four and five steps. |
| [today-publish-discard](checks/today-publish-discard/report.md), [today-siblings](checks/today-siblings/report.md) | `Exclusive`, `OneClose`, `NoClosedOffer` and `NoClosedEffect` break. |
| [today-publish-reset](checks/today-publish-reset/report.md), [today-publish-dispose](checks/today-publish-dispose/report.md) | `Exclusive` and `OneClose` break. |
| [today-pending](checks/today-pending/report.md) | `OneClose` breaks before any transfer. |
| [today-decline-read](checks/today-decline-read/report.md), [today-decline-retry](checks/today-decline-retry/report.md) | `ConfirmedCallback` breaks in three steps. |
| `today-running`, `today-passive`, all corresponding `proposal-*` configurations | All safety rules hold, including all proposals for the failing families above. |
| [without-retire](checks/without-retire/report.md), [without-transfer](checks/without-transfer/report.md), [without-callback](checks/without-callback/report.md) | Removing each change restores its family's failures. |
| [witness-queue](checks/witness-queue/report.md), [witness-running](checks/witness-running/report.md), [witness-publish](checks/witness-publish/report.md), [witness-pending](checks/witness-pending/report.md), [witness-decline](checks/witness-decline/report.md) | All safety rules hold. The 13 negated examples fail as intended, including a late queue callback after a peer receipt and a sibling discarded before the publication reply. |
| `negative-*` | Each of 20 injected faults breaks exactly its expected rules. Together with removals they exercise all 22 safety rules. No mutant snapshots or claims of runtime defects. |

## Limits

These 57 configurations extend the [earlier lifecycle checks](../managed-lifecycle-model/README.md) with separate families, not a product of all timings.
One call has one terminal cause, one possible owner retry and a peer probe before delivery and after local cleanup.
The running case combines dispatch and first effect, then checks settlement after Stop or rejection; the blocked case does not start a worker between the Stop write and notification.
The blocked worker need not return.
The checks neither enumerate arbitrary delays nor prove a real-time bound.
The publication family has at most two prompts, one optional sibling withdrawal and one interruption; it groups synchronous binding and does not model reentrant presenter code or every failure between database commit and publication.
The decline family has one early observer and one later retry, with continuing authority, an unexpired call and a successful reply or an explicit rollback.
It says nothing about callback delivery after revocation, independent withdrawal, lost replies or a crash.
No permissions, producer registrations or product code change here; there is no browser, external provider, multi-machine delivery or durable exactly-once notification test.
