# Room delivery order

A and B follow the same room.
While the host rechecks B's access, it publishes a card and then a message.
A can still read and must receive both, in order, before B's check returns.
If B can still read, B gets the same pair after the check.
If B loses access, the server removes the subscription and tells B's page to refresh the room once.

Each socket now has a [queue per room](../../app/room-delivery.ts).
Leaving a room cancels that subscription's unfinished work, even if the same socket subscribes again before a card finishes rendering.
A new subscription still gets [open prompts and current activity](../../host/frames.ts#L167) once authorized.
Each socket now has its own [room grants](../../host/room-grants.ts), even when two logins report identical roles for the same principal.
The [login tests](../../host/room-grants.test.ts) cover the cases outside this model: concurrent requests, a second sign-in and changes to the viewer while a check or card render is pending.

## Run the checks

From the repository root, with Bun and the workspace dependencies installed:

```bash
model=packages/web/src/testing/room-delivery-model
bun "$model/replay.mjs"
bun "$model/replay.mjs" --reverse-subscriptions
bun test --isolate packages/web/src/host/room-subscriptions.test.ts packages/web/src/host/room-delivery.test.ts
```

Each [replay](replay.mjs) runs 26 cases against the implementation and requires zero counterexamples.
`HostApp.install()` installs the real room service, access checks, revocation callback and subscription handlers.
The fixture supplies storage, kind responses, activity, a fixed clock and the socket transport.
It pauses a chosen grant or button lookup and inspects sends at `setImmediate` while the lookup is still pending.
Delivery here means a call to `send`, not network receipt or browser display.

The [subscription tests](../../host/room-subscriptions.test.ts) also cover two sockets for one principal, a second room, successive card versions, a failed renderer and a room change announced from inside a renderer.
They exercise cancellation during a subscribe request, unfinished renders with queued work, a fresh publication after rejoining, prompt replay, activity and gating.
The [delivery tests](../../host/room-delivery.test.ts) check the boundaries of posts, edits, removals, cards, prompts and replacement checks.

The model check uses Java 17, TLC 2.19 and the offline `statechart` wrapper for `cursor-plugins` revision `a5539b15`.
`STATECHART` overrides the default `~/.agents/skills/statechart/scripts/statechart`.
For a wrapper that would otherwise install dependencies, set `JAVA` and `TLA2TOOLS` to the installed executable and jar first.

```bash
bun "$model/check.mjs"
```

The [checker](check.mjs) runs all 41 configurations in a temporary directory.
It compares exit codes, the exact sets of passing and failing rules and [30 snapshots](checks), then removes the raw output.
It rejects missing counterexamples, unchecked rules, extra violations and runs above 70,000 distinct states.
When editing the model, set `TLA2TOOLS` and run `bun "$model/check.mjs" --size` to count states without invariants.
Use `--write` to regenerate the snapshots after checking the change.

## What the historical replay caught

The [model](RoomDelivery.tla) keeps the original configuration names so the historical counterexamples remain reproducible.
`today` means the shared room chain at `8528902b`, still in use at `18dc480e`.
`proposed` with all three fixes models the implementation now in use.
The public README, chart labels, generated traces and replay diagnostics now use English.
The transitions, eight rules, configurations and expected failures are unchanged.

In a checkout of `18dc480e`, run the following commands to assert the exact historical failures:

```bash
model=packages/web/src/testing/room-delivery-model
bun "$model/replay.mjs" --baseline
bun "$model/replay.mjs" --baseline --reverse-subscriptions
```

`--baseline` expects 11 counterexamples and is supposed to fail on the fixed implementation.
Without that flag both runs at `18dc480e` exit with status 1.
`ab` and `ba` describe the order in which sockets entered the open set, not the order in which they subscribed.
The replay subscribes in the same order by default, and in the opposite order with `--reverse-subscriptions`.
Reversing subscription order did not change the results.

| Before the other check returns | Historical `ba` | Historical `ab` | Current, either order |
| --- | --- | --- | --- |
| Only B pending, or both pending with A granted first: observe A | `[]` | `[host_card]` | `[host_card, host_message]` |
| Both pending with B granted first: observe B | `[host_card]` | `[]` | `[host_card, host_message]` |

Those ten failures cover either final answer for B when A goes first, and a grant for B when B goes first.
Once both checks finished, everyone still authorized got both frames in order.
The eleventh failure was a [card sent to a new subscription](checks/today-rejoin/report.md): the previous subscription's buttons finished after rejoining.
The 15 passing controls were four checks settled before publication, two early denials of B, four replacement checks with prompts, two departures while waiting and three departures during rendering without an immediate rejoin.

A room broadcast and the direct revocation notice both use `room_changed`.
The replay distinguishes a send addressed directly to the socket from a send to the room audience and checks both paths.
In all ten denial cases the server [removes membership](../../host/access.ts#L214) before [notifying the socket directly](../../host/host-app.ts#L84) exactly once.
The other 16 cases have no direct notice.
The model's `emitted` includes only room-audience sends, including the host's `room_changed` broadcast.

## Eight rules and their implementation

| Rule | What must hold |
| --- | --- |
| `VetoNow` | [Invalidation](../../host/access.ts#L256) makes the previous read grant unusable in the same turn. |
| `LatestWins` | Only the [current lookup](../../host/room-grants.ts#L85) can populate the memo. An older answer cannot release or cancel a newer [hold](../../app/room-delivery.ts#L35). |
| `GrantedAtSend` | Every room frame in a batch has a live, readable subscription [at send time](../../app/sockets.ts#L232), including after asynchronous buttons. |
| `NoRevival` | [Unsubscribe](../../host/frames.ts#L182) and [disconnect](../../app/sockets.ts#L121) cancel old work. A new subscription cannot inherit it. |
| `HostOrder`, `HostDrained` | Each subscription receives host frames in publication order, once each. An authorized original reader has the whole sequence when delivery work drains. |
| `DeskOrder`, `DeskDrained` | A prompt precedes its close notice. Both reach an authorized reader once, even if held through a replacement check. |

`Card` and `Post` follow successful storage, not the start of a write.
The old room chain awaited each target's access and buttons in turn before broadcasting the next frame.
Now [card publication](../../host/rooms-service.ts#L301) uses the stored version returned by the write and [queues a render per subscription](../../app/sockets.ts#L156).
`Begin` and `Finish` separate the two sides of that render.
`TailFrame` represents the following message or change notice.
Each [host queue](../../app/room-delivery.ts#L87) waits only for its own render and grant.
The [desk](../../app/app.ts#L181) sends prompts independently; the rules do not order the two streams against each other.

`Refresh` models `accessChanged`, `Changed` models `changed(room)` with a room broadcast, and `Replace` invalidates B's first lookup again.
`Reply` updates access and releases or drops waiting work.
`Leave` covers unsubscribe and disconnect; `Rejoin` covers a successful fresh subscription on the same socket.
No prompt is open in the modeled rejoin, so a legitimate replay cannot be mistaken for old work.

`Runnable` counts delivery steps, not outstanding access checks.
After the producer yields, the model checks for missing frames when no render can start or finish and no following frame can advance.
In the two-reader burst cases it waits for both publications before making this check.
Each reader can start and finish one card and process one following frame, without internal retries.
A check need never return for the other reader to make progress.

## Bounded results

The [small chart](checks/small/chart.mmd) shows one possible order when the grant returns after both streams have work waiting.
In the [two-reader chart](checks/proposed-single-ba-yes/chart.mmd), A receives both frames while B still waits.
The [view](view.mjs) merges equally labelled states, including some prompt transitions during a hold, superseded replies and renders finishing after cancellation.
The two mixed cases exceed the 500-state drawing limit and have reports only.

Each [configuration](cases.mjs) checks all eight rules.
The table counts distinct states.
For single and dual checks A always retains access; `yes` and `no` refer to B's final answer.
A single check concerns B alone; dual checks allow either answer to arrive first.

| Case | Historical `today` | Implemented `proposed` |
| --- | --- | --- |
| One reader, sequential success | — | [10 pass](checks/small/report.md) |
| `single-ba-yes`, `single-ba-no` | [10](checks/today-single-ba-yes/report.md), [9](checks/today-single-ba-no/report.md) break `HostDrained` | [14](checks/proposed-single-ba-yes/report.md), [13](checks/proposed-single-ba-no/report.md) pass |
| `single-ab-yes`, `single-ab-no` | [13](checks/today-single-ab-yes/report.md), [12](checks/today-single-ab-no/report.md) break `HostDrained` | [14](checks/proposed-single-ab-yes/report.md), [13](checks/proposed-single-ab-no/report.md) pass |
| `dual-ba-yes`, `dual-ba-no` | [15](checks/today-dual-ba-yes/report.md), [12](checks/today-dual-ba-no/report.md) break `HostDrained` | [20](checks/proposed-dual-ba-yes/report.md), [18](checks/proposed-dual-ba-no/report.md) pass |
| `dual-ab-yes`, `dual-ab-no` | [15](checks/today-dual-ab-yes/report.md), [14](checks/today-dual-ab-no/report.md) break `HostDrained` | [20](checks/proposed-dual-ab-yes/report.md), [18](checks/proposed-dual-ab-no/report.md) pass |
| `boundary`: card, change notice and prompt overlap | [128 pass](checks/today-boundary/report.md) | [128 pass](checks/proposed-boundary/report.md) |
| `replace`: either answer for each lookup | [351 pass](checks/today-replace/report.md) | [351 pass](checks/proposed-replace/report.md) |
| `drop`: unsubscribe or disconnect while waiting | [17 pass](checks/today-drop/report.md) | [17 pass](checks/proposed-drop/report.md) |
| `rejoin`: subscribe again before or after rendering finishes | [11 break `NoRevival`](checks/today-rejoin/report.md) | [10 pass](checks/proposed-rejoin/report.md) |
| `mixed`: checks before, during or after publication, a replacement for B, either reader can lose access | — | [A first](checks/proposed-mixed-ab/report.md) and [B first](checks/proposed-mixed-ba/report.md) each pass at 1,792 states |

### Negative controls

| Change | Required violations |
| --- | --- |
| [Share one queue](checks/without-isolate/report.md) | `HostDrained` |
| [Let a message overtake the card](checks/without-fifo/report.md) | `HostOrder`, `HostDrained` |
| [Reuse a subscription](checks/without-lifetime/report.md) | `NoRevival` |
| `DelayVeto`: retain the old grant | `VetoNow` |
| `AcceptOld`: honor a superseded answer | `VetoNow`, `LatestWins`, `GrantedAtSend` |
| `BypassFinal`: skip the final card check | `GrantedAtSend` |
| `LoseWaiting`: clear the queues on recheck | `HostOrder`, `HostDrained`, `DeskOrder`, `DeskDrained` |
| `RepeatCard`: send the card twice | `HostOrder`, `HostDrained` |
| `SwapDesk`: reverse the prompt and close notice | `DeskOrder`, `DeskDrained` |

Five more configurations require TLC to refute claims that specific paths are impossible while all eight rules hold.
`independent` must reach A first, B first and both done; `denial` must reach A done with B denied.
`replacement` requires both a newer grant releasing both streams first and an older reply leaving both streams on hold.
`discard` requires rejoining during a render; `disconnect` requires a grant after disconnect.

## Limits

The model covers one room with at most two distinct principals, one started, ungated socket each, both initially authorized.
It allows at most two checks per reader, one card, one following message or change notice, one prompt and close notice, and one departure and rejoin.
Each family explores a subset of these events, not their full product.
The model combines registration with starting a check and memo updates with releasing the hold; it does not enumerate every microtask between them.
It assumes successful storage, button rendering and transport.

The model excludes additional sockets, queued work not yet addressed at departure, fresh posts after rejoining, login and list notices, timers and expiry, changes in roles or button permissions, initial history, new connections after disconnect, process restarts and transport failures.
`CHECK_DEADLOCK FALSE` permits a run to stop at any step.
The checks establish neither a delivery deadline nor a bound on pending publications if a reader's own lookup never returns.
