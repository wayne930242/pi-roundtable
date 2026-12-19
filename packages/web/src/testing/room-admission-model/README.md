# A refused leave while room access is pending

An open socket follows a room when a new access check starts.
A required step blocks the reader's request to leave.
The reader completes the step and reports visibility, so the server tries to replay the open prompt.
The room publishes a message before the check grants access.
At `edcff5bc` the socket still follows the room and can read it, but the server has sent neither the replay nor the message.

The [original model](../room-delivery-model/README.md) starts with ungated subscribers.
This [additional model](RoomAdmission.tla) covers membership requests that overlap login, the gate and room access.
The server now follows the model's `proposal`: a leave request cancels the old deliveries without discarding the pending access check.

## Reproduce the result

From the repository root with the workspace dependencies installed:

```bash
m=packages/web/src/testing/room-admission-model
bun "$m/replay.mjs"
bun "$m/history.mjs"
bun test --isolate "$m/refused-leave.test.mjs"
```

The [strict replay](replay.mjs) requires all 50 cases to pass.
The [route tests](refused-leave.test.mjs) also repeat the refused leave while a card is still rendering.
For the original result, run `bun "$m/replay.mjs" --baseline` at `6dc2bf5d`, which includes the probes and the unchanged implementation from `edcff5bc`.
That mode accepts only the original 10 counterexamples and 40 controls.
The [history command](history.mjs) exports `packages/web/src` from two local Git objects into separate temporary directories, uses the installed core and dependencies, runs the same probes and removes both copies.
It neither changes the checkout nor fetches history.

The [fixture](route.mjs) opens a real `SocketRoute`, submits JSON through `route.message` and observes `send` and `route.close`.
`HostApp.install()` registers room access, membership handlers, room services and the revocation callback.
`OwnerDesk` supplies live prompts, replay and withdrawal.
The fixture supplies a signed-in identity, login and gate answers, kind responses, storage, activity, a fixed access clock and the transport.
Each barrier must have entered its lookup before release.
`setImmediate` yields to runnable work with that lookup still blocked; no assertion depends on elapsed time.

| Checkpoint in the real route | Observation on `edcff5bc` |
| --- | --- |
| Refresh starts before leave; grant after publication | `gate:1, refused:gated, gate:0`, membership and `readNow` both true. |
| Same steps, refresh starts after refusal | The same three control frames plus `prompt:open` and `post:new`. |
| Grant after the gate lifts but before the first post | Both posts and the close notice arrive without the prompt. |
| Close during the first publication, then grant before the second | Only `post:two` arrives. |
| Replace after the first post, then close and publish again | Only `post:two` and `closed:open` arrive. Neither order of conflicting replies repairs the missing prefix. |
| Replace after refusal but before visibility | The latest grant releases both streams. A denial removes membership before one direct `room_changed`. |
| Denial while the gate is still up | The host attempts one direct notice after removal. The gate filters it out. No room content reaches the socket. |
| A different subscriber and a second room on the original socket | Both receive their own posts before the first room's check returns. The original room still loses its replay and post. |

The ten failures comprise the first pending case, three losses of both complete streams, two replacement gaps, two grants between events, one case with a blocked old card and withdrawn prompt, and the original subscription in the independence case.
The literal regression starts with a prompt the reader has already seen, so it tests the missing replay.
In the two-post replacement cases the prompt opens during the gate: the reader who gets only its close notice never got the prompt at all.
`old-work` checks the new streams immediately after the grant, with the old render still blocked, and requires no further send when it finishes.
The two streams are compared separately while both are pending.
The baseline checks every send, including control frames, and distinguishes an attempted direct revocation from a room broadcast with the same wire type.

## Which frame owns the subscription?

[Socket callbacks](../../../../../src/core/http/websocket.ts) can overlap.
[The route](../../app/socket.ts) captures the request before it awaits login and the gate.
A [leave ticket](../../app/room-delivery.ts) immediately stops traffic; the [handler](../../host/frames.ts) removes membership only after admission.
An admitted join can consume a pending older leave before looking up access.
A late handler must neither revive its previous subscription nor cancel a newer one.

The [crossing probes](crossings.mjs) pause the first frame at login and repeat at the gate.
Each row represents two schedules.
The two refused-leave probes above complete each historical run of 16 cases.

| First frame and later operation | `18dc480e` | `c5b21369` | `edcff5bc` |
| --- | --- | --- | --- |
| Join, then leave | Resurrected | Resurrected | Absent |
| Join, then close | Added to the closed socket's set | Same | Never added |
| Join, leave, rejoin | Prompt and activity twice | Same | Once |
| Leave, complete a new join | Later removed | Same | Kept |
| Leave, rejoin and finish an old render | Old card sent, then removed | Same | No old card, new post sent |
| Leave, pending join from outside the room | Kept | Join cancelled | Kept |
| Leave, refresh an existing reader, pending join | Kept | Join cancelled | Kept |
| Both refused-leave schedules | Both pass | Both pass | Only refresh after refusal passes |
| Counterexamples out of 16 | 10 | 14 | 1 |

The other current controls pause a join during the room read itself, serialize leave and rejoin, close a connection, reject login on either request, and let an older gate answer arrive after a new join.
Login refusal requests a transport close; the replay invokes the actual close callback separately.
Removing a socket need not empty its raw membership set, but a late grant must not add a subscription.
The historical model label `dispatch` refers to `c5b21369`, not `18dc480e`.

A join paused in login or at the gate has not begun a room read.
A join paused in the room read itself can [share the same pending lookup](../../host/access.ts) with its replacement.
The route probe checks that both handlers start before release, their read promises settle in registration order and the room kind receives exactly one lookup.
The [first waiter](checks/proposal-join-rejoin/chart.mmd) sees the newer join still pending and must leave its token intact.
The second waiter then adds the subscription and replays the prompt once.

## When delivery resumes

At `edcff5bc`, dropping the delivery at intake cancels the old render and waiting queues but also discards the handle that [the current refresh](../../host/access.ts) will release.
A refused leave retains membership.
After the gate lifts, the next delivery object has no hold and the [send check](../../app/sockets.ts) finds no memo yet.
A later grant cannot recover work already discarded.

The [delivery queue](../../app/room-delivery.ts) now passes only the pending check to a fresh queue at intake.
If the gate refuses the leave, open prompts and new posts from the moment the gate lifts wait for the latest check.
An actual departure, disconnect or admitted superseding join cancels the queue.
A new subscription can share a current grant but gets its own replay and subsequent work.
The server does not replay posts from before the leave request or while the gate was up.

Two observations do not settle policy: whether to defer a direct notice filtered by the gate, and which of two contradictory gate answers should govern the socket.
The late-gate probe records that the last completion updates the gate even if its membership ticket is obsolete.
It blocks a post until visibility clears the gate, which starts a separate prompt replay.
The eight rules do not turn room-access precedence into a new login or gate precedence rule.

## Model checks

Use Java 17, TLC 2.19 and the offline `statechart` wrapper for `cursor-plugins` revision `a5539b15`.
`STATECHART` defaults to `~/.agents/skills/statechart/scripts/statechart`.
Set `TLA2TOOLS` to the installed jar for plain TLC and `JAVA` to the Java executable if needed.

```bash
m=packages/web/src/testing/room-admission-model
bun "$m/check.mjs" --size
bun "$m/check.mjs"
bun "$m/check.mjs" --only intake-pending
```

The [checker](check.mjs) generates 74 [configurations](cases.mjs) and runs each in a fresh temporary directory.
`--size` counts distinct states without invariants and checks for paths that stop prematurely.
For this count only, `AuditNext` adds a self-loop at complete states and enables deadlock detection.
A missing pause boundary in the small case produces a four-state deadlock instead of a passing result.
The full check compares exit status, every held and broken invariant, and 54 snapshots of configs, reports and Mermaid charts, including the [small chart](checks/small/chart.mmd).
It rejects incomplete results and families above 70,000 states.
`--write` regenerates snapshots only after all expected verdicts match.

### Original guarantees

| Original invariant | Check at the admission boundary |
| --- | --- |
| `VetoNow` | Invalidation immediately makes the old grant unusable. |
| `LatestWins` | A superseded answer cannot populate the memo or remove a still-authorized reader. |
| `GrantedAtSend` | The last step's room sends require an open, ungated, unfenced subscription and an authoritative grant. |
| `NoRevival` | An obsolete join cannot complete and the previous render cannot deliver into the next subscription. |
| `HostOrder`, `DeskOrder` | Each observed stream must be a prefix of its source obligations. An orphan close or a second post without the first breaks order. |
| `HostDrained`, `DeskDrained` | When a reader is entitled and no delivery step for that stream remains, its observed history must equal the source history. |

`Membership` and `DirectNotice` are diagnostics for the final subscription and the separate revocation path.
The model records room sends separately from a direct notice.
A current denial after ungating owes one notice after removal, never a room-audience send.
The other reader is always authorized; its queue can drain even with the first lookup unresolved.
No rule orders desk events against host events.

### Bounded results

Each cell gives distinct states and any violations.
A number alone means all eight rules and both diagnostics hold.
"Loss" means both drain checks fail, and "gap" means both order checks also fail.
The [pending report](checks/intake-pending/report.md) follows the literal regression; [between](checks/intake-between/report.md) shows the missing prefixes.

| Refused-leave family | `intake` | `proposal` |
| --- | --- | --- |
| `pending`, `after`: refresh before leave or after refusal | 11 loss, 11 | 11, 11 |
| `gated`: answer before lifting the gate | 14 | 14 |
| `pair`: two posts, prompt and close | 16 loss | 14 |
| `before`, `restore`: replace before leave or after refusal | 21 loss, 22 | 22, 22 |
| `between`: replace after first post | 21 gap | 22 |
| `mixed`: allow either answer around gate, desk and host events | 297 gap | 163 |
| `independent`: separate authorized reader | 14 loss | 12 |
| `depart`, `disconnect`: exit before grant | 12, 12 | 11, 11 |
| `renew`, `overtake`: leave completes first or a new join consumes it | 16, 16 | 15, 15 |
| `old-work`: obsolete render, post and withdrawn prompt | 12 loss | 12 |

| Crossing family | `dispatch` | `intake` |
| --- | --- | --- |
| `join-leave` | 10: revival, membership, both orders | 8 |
| `join-close` | 7: revival, membership | 6 |
| `join-rejoin` | 12: revival, desk order and drain | 11 |
| `joined` | 9: membership, host drain | 10 |
| `render` | 10: membership, revival, host order and drain | 11 |
| `read-member`, `read-empty` | 10, 9: membership and both drains | 11, 10 |

The proposal's `small` example has 10 states.
`race` and `gate-race` explore a leave completing on either side of the second admission and grant, paused at login (19 states) or the gate (15).
`late-gate` (11) and `login-stop` (5) distinguish gate completion from login refusal.
Pausing the first join at read time passes `join-leave` (9), `join-rejoin` (12) and `join-close` (7).
`render` and `read-member` each pass at 11 states.

### Negative controls and reachable paths

Removing [tickets](checks/without-tickets/report.md) loses the pending join, its replay and new post.
Removing [hold](checks/without-hold/report.md) loses the replay and post after refusal.
`DelayVeto`, `AcceptOld` and `BypassFinal` retain an obsolete grant, honor a superseded answer or send without checking the memo.
`ReuseRender`, `RepeatHost`, `SwapDesk`, `LoseWaiting`, `LoseNotice` and `SharedQueue` revive old work, duplicate a post, reverse the desk pair, erase pending work, suppress a direct notice or block the other reader.
`EraseNewer` lets the first waiter delete its successor's token: membership and both drain checks fail.
The checker requires the exact violations for each mutation and a negative control for every invariant.

Ten witness runs add negated reachability claims that TLC must refute without breaking the delivery rules.
`NoEarlierWaiter` must fail between the two handlers of a shared grant, before the current join adds membership.
The other witnesses require both streams waiting after ungating, denial with and without a visible notice, both orders of replacement replies, an independent delivery before grant, a fresh replay, a late leave, a close followed by a stale completion, a clean release despite obsolete work, and a join overtaking leave.

## Bounds

The families isolate one room, one started socket and at most one independently readable peer, two room lookups, one old render, up to two posts, one open prompt and its close, one fresh prompt and a rejoin.
The second room, activity, prompt identities and exact control frames are replay observations.
Crossing families fix a pause and the relative order of selected callbacks; the mixed family varies answer placement, replacement, publication and drain, not every socket event together.
The [view](view.mjs) merges identical labels, including superseded completions that do not alter the displayed outcome.

One step can combine synchronous callbacks, a successful admission with starting the read, or a memo answer with releasing waiting callbacks.
The model omits initial authentication, changes of identity or role, transport handshake timing, unrelated subscriptions, timer expiry, restarts and failed persistence, rendering or transport.
`CHECK_DEADLOCK FALSE` permits stopping at any step.
The model checks finite histories at delivery boundaries, not eventual replies, deadlines, network receipt or browser display.
