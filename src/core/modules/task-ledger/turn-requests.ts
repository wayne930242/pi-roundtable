import { AsyncLocalStorage } from "node:async_hooks";
import type { TransactionSQL } from "bun";
import {
	inCustomPublication,
	type TaskTurnGuard,
} from "../../domain/task-turn-guard.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import { type Actor, type LedgerHost, requiresReassignment } from "./access.ts";
import { startOrigin } from "./approval-origins.ts";
import {
	type Arrival,
	checkArrival,
	isErrand,
	stopArrival,
} from "./arrivals.ts";
import {
	admitCampaign,
	checkCampaignRequest,
	checkPreparedLink,
	checkUnclosed,
} from "./campaigns.ts";
import { applyChange } from "./commands.ts";
import {
	checkOpening,
	type Opening,
	protectRequest,
} from "./draft-admission.ts";
import { appendArrival } from "./history-writes.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { mainTurn } from "./main-turn.ts";
import { type LiveLink, managerSession } from "./reads.ts";
import { checkTiming } from "./standing-dispatch.ts";

interface Publication {
	manager: TaskLedgerView;
	id: string;
	lease: string;
	requireUnclosed?: true;
	check(version: number): void;
	used: boolean;
}

// Scope just the original view's call to startRun. Neither an unrelated publisher nor a
// copied manager can supply a reservation. A nested start is always a separate takeover.
const publication = new AsyncLocalStorage<Publication>();

/** A session can outlive many turns. Only work descended from this guarded
 * dispatch may present its lease; never expose the lease on a public tool turn. */
export const campaignTurn = new AsyncLocalStorage<{
	ledger: object;
	turnId: string;
	conversationId: string;
	lease: string;
	signal: AbortSignal;
	identity?: IdentityRef;
}>();

export function claimPublication(manager: TaskLedgerView, id: string) {
	if (inCustomPublication()) throw new TaskLedgerError("denied");
	const issued = publication.getStore();
	if (!issued || issued.manager !== manager || issued.id !== id || issued.used)
		return;
	issued.used = true;
	return issued;
}

/** All publishers lock the task before the definition. Direct startRun supersedes every
 * pending request. A queued publisher must leave its later, already admitted successors
 * alone: admission numbers are allocated under the very same task lock. */
export async function beginPublication(
	tx: TransactionSQL,
	host: LedgerHost,
	row: LiveLink,
	issued?: Publication,
) {
	const { conversation_id: id, version } = row;
	if (await requiresReassignment(tx, host, row))
		throw new TaskLedgerError("conflict");
	if (!issued) {
		await tx`UPDATE ledger_turn_requests SET pending = false WHERE conversation_id = ${id} AND pending`;
		return;
	}
	// Do not displace a knight who closed while this request was being prepared.
	if (issued.requireUnclosed) await checkUnclosed(tx, id);
	const pending: { lease: string }[] =
		await tx`UPDATE ledger_turn_requests SET pending = false
		WHERE conversation_id = ${id} AND pending AND admission <= (
			SELECT admission FROM ledger_turn_requests WHERE lease = ${issued.lease}
		) RETURNING lease`;
	issued.check(version);
	if (!pending.some((row) => row.lease === issued.lease))
		throw new TaskLedgerError("denied");
}

/** Only this transaction sees the tentative reopen. A refused link or duplicate admission
 * rolls back the revision, event and cards before any notification. */
export async function reopen(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	taskId: string,
	version: number,
	id: string,
) {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const change = await applyChange(tx, host, actor, taskId, version, {
		kind: "reopen",
	});
	// Never lock a second task for a mismatched conversation.
	if (!change.result.sessions.some((s) => s.conversationId === id))
		throw new TaskLedgerError("conflict");
	const live = await managerSession(tx, host, actor, id);
	if (live?.id !== taskId) throw new TaskLedgerError("conflict");
	return change;
}

type Work<T> = (tx: TransactionSQL, actor: Actor) => Promise<T>;

export function turnGuard(
	host: LedgerHost,
	ledger: object,
	manager: TaskLedgerView,
	leases: WeakMap<object, string>,
	run: <T>(operation: Work<T>) => Promise<T>,
	write: <T>(operation: Work<{ result: T; changed: boolean }>) => Promise<T>,
	main: ReturnType<typeof mainTurn>,
	identity?: IdentityRef,
	opening?: Opening,
	arrival?: Arrival,
): TaskTurnGuard {
	return {
		ledger,
		identity,
		unattended: !!opening?.scheduled || !!arrival,
		timeLimitMs: isErrand(arrival) ? arrival.timeLimitMs : undefined,
		cause: opening?.scheduled
			? { kind: "schedule", name: opening.scheduled.title }
			: arrival?.cause,
		async reserve(principal, taskId, id, requestId, admission) {
			const lease = opening?.lease ?? crypto.randomUUID();
			const decision = admission?.decision;
			if (
				decision &&
				(!host.approvalProducer ||
					opening ||
					admission?.resume ||
					!admission?.requireUnclosed ||
					!admission.checkSession)
			)
				throw new TaskLedgerError("denied");
			const requireUnclosed = admission?.requireUnclosed;
			const checkSession = opening?.checkSession ?? admission?.checkSession;
			const lock = async (
				tx: TransactionSQL,
				actor: Actor,
				stopper?: TaskTurnGuard,
				stopping = false,
			) => {
				if (actor.owner !== principal) throw new TaskLedgerError("denied");
				const row = await managerSession(tx, host, actor, id, "write");
				if (row?.id !== taskId) return;
				if (
					!(await lockOwner(
						tx,
						principal,
						stopper ? stopper.identity : identity,
					))
				)
					throw new TaskLedgerError("denied");
				if (!stopping && requireUnclosed && row.campaign_enabled)
					await checkUnclosed(tx, id);
				return row;
			};
			if (
				opening &&
				(!admission || admission.resume || opening.conversationId !== id)
			)
				throw new TaskLedgerError("denied");
			if (admission && (admission.resume || opening)) await admission.recheck();
			const { version, draft, target } = await write(async (tx, actor) => {
				const change =
					opening && admission
						? await applyChange(
								tx,
								host,
								actor,
								taskId,
								admission.version,
								{ kind: "newSession" },
								opening,
							)
						: admission?.resume
							? await reopen(tx, host, actor, taskId, admission.version, id)
							: undefined;
				const row = await lock(tx, actor);
				if (
					!row ||
					// A decision checks its original revision's intervening events in
					// checkSession. A report or sibling link does not change its grant.
					(admission &&
						!decision &&
						row.version !== (change?.result.version ?? admission.version))
				)
					throw new TaskLedgerError("conflict");
				if (
					!opening &&
					(row.campaign_enabled ||
						row.work?.initial?.conversationId === id ||
						row.campaign_document !== null)
				)
					await checkOpening(tx, id);
				if (!opening) {
					if (!decision && (await requiresReassignment(tx, host, row)))
						throw new TaskLedgerError("conflict");
					await checkPreparedLink(tx, row);
				}
				// On a prepared branch, reserve (including reopen), input and first
				// dispatch are separate commits. Each needs its own source lock.
				const draft =
					!opening && row.work?.source !== undefined && !row.work.initial
						? admission
						: undefined;
				const authorize = decision
					? checkSession
					: (opening?.checkSession ?? draft?.checkSession);
				if (authorize && (await authorize(tx)) !== true)
					throw new TaskLedgerError("denied");
				if (row.campaign_enabled)
					await checkCampaignRequest(tx, actor, taskId, requestId);
				const [inserted] =
					await tx`INSERT INTO ledger_turn_requests (conversation_id, request_id, lease)
					VALUES (${id}, ${requestId}, ${lease}) ON CONFLICT DO NOTHING RETURNING 1`;
				if (!inserted) throw new TaskLedgerError("conflict");
				if (opening) {
					await protectRequest(tx, lease);
					if (opening.again && !opening.scheduled && !opening.from) {
						if (row.campaign_document === null)
							throw new TaskLedgerError("conflict");
						opening.repeatDocument = row.campaign_document;
					}
				}
				if (admission && admission.veto() !== false)
					throw new TaskLedgerError("denied");
				return {
					result: {
						version: row.version,
						draft,
						target: { team: actor.team, owner: actor.owner, taskId },
					},
					changed: change?.changed ?? false,
				};
			});
			opening?.admitted();
			return {
				version,
				draft,
				withinMain: main(target, lease, !!arrival && !isErrand(arrival)),
				pending: () =>
					run(async (tx, actor) => {
						if (!(await lock(tx, actor))) return false;
						const [row] =
							await tx`SELECT 1 FROM ledger_turn_requests WHERE lease=${lease} AND pending`;
						return !!row;
					}),
				async publish(check) {
					const handle = await publication.run(
						{ manager, id, lease, requireUnclosed, check, used: false },
						() => manager.startRun(id),
					);
					// Never even attempt failure settlement through a substituted handle.
					if (leases.get(handle) !== lease) throw new TaskLedgerError("denied");
					return handle;
				},
				async decide(handle, effect, stopper, dispatch) {
					const accepted = await run(async (tx, actor) => {
						const claiming = !!(decision && dispatch);
						const row = await lock(tx, actor, stopper, !handle && !claiming);
						if (!row || (handle && leases.get(handle) !== lease)) return false;
						if (
							dispatch &&
							!(await tx`SELECT 1 FROM ledger_task_mains WHERE lease=${lease}`)
								.length
						)
							return false;
						if (decision) {
							if (handle || !admission || !checkSession) return false;
							// A decision spends its own pending request. It must never publish a
							// model lease, supersede another reservation or admit a campaign.
							if (!dispatch && !decision.signal.aborted) return false;
							const [pending] =
								await tx`UPDATE ledger_turn_requests SET pending=false WHERE lease=${lease} AND pending RETURNING 1`;
							if (!dispatch) return effect(row.version);
							if (
								!pending ||
								dispatch.cancelled() ||
								!(await checkSession(tx)) ||
								admission.veto() !== false
							)
								return false;
							await tx`INSERT INTO ledger_approval_receipts (conversation_id,request_id,proof,occurrence)
								VALUES (${id},${requestId},${decision.proof},${decision.occurrence})`;
							if (admission.veto() !== false || !effect(row.version, true))
								throw new TaskLedgerError("denied");
							return true;
						}
						const [current]: { pending: boolean }[] =
							await tx`SELECT r.pending FROM ledger_turn_requests r
							LEFT JOIN ledger_status_cards c ON c.conversation_id = r.conversation_id
							WHERE r.conversation_id = ${id} AND r.lease = ${lease}
							AND (c.lease = r.lease OR (${!handle} AND r.pending))
							AND (${!opening || !handle} OR r.opening_until IS NOT NULL)`;
						if (!current) return false;
						// Stop and dispatch serialize on the same task lock. A cancelled start
						// still settles its lease but must never stage a campaign.
						if (
							handle &&
							checkSession &&
							!dispatch?.cancelled() &&
							(await checkSession(tx)) !== true
						)
							throw new TaskLedgerError("denied");
						// Conversion can win after a generic handoff was saved. The
						// history check then predates the new brief, even on a legacy link.
						// An errand carries no brief, only work this conversation set up.
						if (
							handle &&
							!opening &&
							!isErrand(arrival) &&
							row.work &&
							row.standing_request_id &&
							row.version !== version &&
							!dispatch?.cancelled()
						) {
							if (!dispatch) throw new TaskLedgerError("conflict");
							const [speech] = await tx`SELECT 1 FROM ledger_messages
								WHERE conversation_id=${id} AND turn_id=${dispatch.turnId} AND role='user'`;
							if (!speech) throw new TaskLedgerError("conflict");
						}
						if (
							handle &&
							!dispatch?.cancelled() &&
							(await requiresReassignment(tx, host, row))
						)
							throw new TaskLedgerError("conflict");
						let staged = false;
						if (arrival && handle && !dispatch?.cancelled()) {
							if (!dispatch) throw new TaskLedgerError("denied");
							await checkUnclosed(tx, id);
							await checkArrival(tx, arrival, row, lease);
							await appendArrival(tx, arrival, dispatch.turnId);
							staged = true;
						}
						if (handle && row.campaign_enabled) {
							// Older hosts share this registry but cannot identify the input
							// or distinguish dispatch from a cancelled start. Never guess.
							if (!dispatch) throw new TaskLedgerError("denied");
							if (opening?.scheduled && !dispatch.cancelled()) {
								if (!dispatch.signal) throw new TaskLedgerError("denied");
								await checkTiming(tx, opening.scheduled);
							}
							if (!dispatch.cancelled())
								staged =
									(await admitCampaign(tx, row, requestId, dispatch.turnId)) ||
									staged;
						}
						// A turn can stop before a reply. Record its exact input even when
						// the dispatch does not establish a draft progress cutoff.
						if (handle && dispatch && !dispatch.cancelled()) {
							const progress =
								!row.campaign_enabled || (row.work && staged)
									? tx`progress_after=${row.version},`
									: tx``;
							await tx`UPDATE ledger_turn_requests SET ${progress} dispatch_turn_id=${dispatch.turnId}
								WHERE lease=${lease}`;
							staged = true;
						}
						const origin =
							handle &&
							host.approvalProducer &&
							dispatch?.speakerId &&
							!dispatch.cancelled()
								? await startOrigin(
										tx,
										host.approvalProducer,
										actor,
										row,
										requestId,
										dispatch.turnId,
										dispatch.speakerId,
										identity,
										opening?.scheduled,
									)
								: undefined;
						const invoke = () =>
							effect(row.version, staged || !!origin, origin);
						// A synchronous veto rolls back the tentative admission. Never wait for inference.
						const applied =
							handle && row.campaign_enabled && dispatch?.signal
								? campaignTurn.run(
										{
											ledger,
											turnId: dispatch.turnId,
											conversationId: id,
											lease,
											signal: dispatch.signal,
											identity,
										},
										invoke,
									)
								: invoke();
						if (!applied) {
							if (staged) throw new TaskLedgerError("denied");
							return false;
						}
						if (arrival && !handle) await stopArrival(tx, arrival, lease);
						if ((!handle && current.pending) || (opening && handle))
							await tx`UPDATE ledger_turn_requests SET pending = false, opening_until = NULL WHERE lease = ${lease}`;
						return true;
					});
					if (accepted && handle) opening?.released();
					return accepted;
				},
			};
		},
	};
}
