import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import {
	type Actor,
	assignmentGeneration,
	type Book,
	type LedgerHost,
} from "./access.ts";
import type { campaignAccess } from "./campaign-access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";
import {
	inbox,
	type StandingPosition,
	type StandingRequest,
	standingRecord,
} from "./standing-records.ts";
import { previous, type StandingAsk } from "./standing-replay.ts";
import { disableTiming, readTimings } from "./standing-timing.ts";
import {
	type Confirmation,
	checkReplay,
	confirmation,
	firstRuns,
	settings,
	snapshot,
	transfer,
} from "./standing-transfer.ts";
import { dropCheck, markReviewed, requestCheck } from "./task-check-records.ts";
import type { CheckRunner } from "./task-check-runner.ts";
import { archiveUnstarted } from "./task-checks.ts";

type OwnerStanding = NonNullable<TaskLedgerView["ownerStanding"]>;
type Operations = ReturnType<OwnerStanding> &
	Pick<TaskLedgerView, "proposeStanding">;
type Decision = Parameters<NonNullable<Operations["dismissStanding"]>>[1];
type Work<T> = (tx: TransactionSQL, actor: Actor) => Promise<T>;
interface Review {
	kind: "review";
	host: LedgerHost;
	lockedTaskVersion: number;
	id: string;
	version: number;
	draft: Omit<NonNullable<StandingRequest["review"]>, "agent"> & {
		taskId: string;
	};
	/** Why it suggests otherwise than the owner chose. */
	reason?: string;
}

type Event =
	| Review
	| StandingAsk
	| {
			kind: Decision;
			id: string;
			version: number;
			host: LedgerHost;
			changed(): void;
	  }
	| {
			kind: "confirm";
			id: string;
			version: number;
			input: Confirmation;
			host: LedgerHost;
			changed(): void;
	  };

export const standingFlow = [
	{ from: "absent", event: "propose", to: "pending", allow: "campaign" },
	{ from: "absent", event: "initiate", to: "pending", allow: "owner" },
	{ from: "pending", event: "review", to: "pending", allow: "coordinator" },
	{ from: "pending", event: "refuse", to: "refused", allow: "owner" },
	{ from: "pending", event: "cancel", to: "cancelled", allow: "owner" },
	{ from: "pending", event: "confirm", to: "confirmed", allow: "owner" },
] as const;

function required(value: string) {
	if (!text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

/** The campaign path already holds the assignment, turn and task locks. Owner
 * decisions and coordinator reviews serialize on that same task. */
async function applyStanding(
	tx: TransactionSQL,
	actor: Actor,
	event: Event,
): Promise<StandingRequest> {
	const rule = standingFlow.find((entry) => entry.event === event.kind);
	if (!rule) throw new TaskLedgerError("invalid");
	const role = !actor.manager
		? "campaign"
		: actor.agent === null
			? "owner"
			: "coordinator";
	if (rule.allow !== role) throw new TaskLedgerError("denied");
	let id: string;
	if ("taskId" in event) {
		if (rule.from !== "absent") throw new TaskLedgerError("transition");
		const replay = await previous(tx, actor, event);
		id = replay ?? crypto.randomUUID();
		if (!replay) {
			const proposal = event.kind === "propose" ? event.proposal : undefined;
			await tx`INSERT INTO ledger_standing_requests
				(id,team_id,owner_id,task_id,conversation_id,owner_key,reason,suggested_schedule,future_work)
				VALUES (${id},${actor.team},${actor.owner},${event.taskId},${event.conversationId},
					${event.kind === "initiate" ? event.key : null},${proposal?.reason ?? null},
					${proposal?.suggestedSchedule ?? null},${proposal?.futureWork ?? null})`;
			await requestCheck(
				tx,
				actor,
				event.taskId,
				id,
				event.kind === "initiate" ? event.fresh : undefined,
			);
		}
	} else if (event.kind === "review") {
		id = event.id;
		const current = await standingRecord(tx, actor, id);
		const {
			taskId,
			taskVersion,
			duplicateCheck,
			document,
			assignee = null,
			schedules = null,
		} = event.draft;
		if (!current || current.taskId !== taskId || !actor.generation)
			throw new TaskLedgerError("denied");
		if (current.status !== rule.from || event.version !== 1)
			throw new TaskLedgerError("conflict");
		if (current.review) {
			const [same] =
				await tx`SELECT 1 FROM ledger_standing_reviews WHERE request_id=${id}
				AND agent=${actor.agent} AND generation=${actor.generation} AND task_version=${taskVersion}
				AND duplicate_check=${duplicateCheck} AND document=${document}
				AND assignee IS NOT DISTINCT FROM ${assignee}
				AND schedules IS NOT DISTINCT FROM ${schedules}::jsonb`;
			if (!same) throw new TaskLedgerError("conflict");
			return current;
		}
		// Later task progress invalidates a new draft, not an exact receipt.
		if (event.lockedTaskVersion !== taskVersion)
			throw new TaskLedgerError("conflict");
		if (schedules) firstRuns(schedules);
		const birth =
			assignee === null
				? null
				: await assignmentGeneration(tx, event.host, actor.team, assignee);
		await tx`INSERT INTO ledger_standing_reviews
			(request_id,agent,generation,task_version,duplicate_check,document,assignee,assignee_generation,schedules)
			VALUES (${id},${actor.agent},${actor.generation},${taskVersion},${duplicateCheck},${document},
				${assignee},${birth},${schedules}::jsonb)`;
		await markReviewed(tx, id, event.reason);
	} else {
		id = event.id;
		const current = await standingRecord(tx, actor, id);
		if (!current) throw new TaskLedgerError("denied");
		if (event.kind === "confirm" && current.taskId !== event.input.taskId)
			throw new TaskLedgerError("conflict");
		if (event.version === current.version - 1 && current.status === rule.to) {
			if (event.kind === "confirm") await checkReplay(tx, event.input);
			return current;
		}
		if (current.status !== rule.from || event.version !== current.version)
			throw new TaskLedgerError("conflict");
		const saved = event.kind === "confirm" ? snapshot(event.input) : null;
		await tx`INSERT INTO ledger_standing_decisions (request_id,status,settings) VALUES (${id},${rule.to},${saved}::jsonb)`;
		if (
			event.kind === "confirm" &&
			(await transfer(tx, event.host, actor, event.input))
		)
			event.changed();
		if (event.kind === "cancel" || event.kind === "refuse") {
			await dropCheck(tx, id);
			// Nothing is left of a task that was made only for this request.
			if (await archiveUnstarted(tx, event.host, actor, current.taskId, id))
				event.changed();
		}
	}
	const saved = await standingRecord(tx, actor, id);
	if (!saved) throw new TaskLedgerError("conflict");
	return saved;
}

/** Only the coordinator tool supplies this event, after checking the live turn
 * and locking the task, generation and owner. No owner or worker write port. */
export function recordReview(tx: TransactionSQL, actor: Actor, event: Review) {
	return applyStanding(tx, actor, event);
}

/** Asks for a task that is standing from the start. The caller has just made the task. */
export function requestFresh(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	schedules: readonly StandingRecurrence[],
) {
	const key = crypto.randomUUID();
	const event = {
		kind: "initiate",
		taskId,
		conversationId: null,
		key,
	} as const;
	return applyStanding(tx, actor, { ...event, fresh: { schedules } });
}

export function standingOperations(
	host: LedgerHost,
	campaign: ReturnType<typeof campaignAccess>,
	transaction: <T>(operation: Work<T>) => Promise<T>,
	pages: PageCursors<StandingPosition>,
	speaker: string | undefined,
	identity: IdentityRef | undefined,
	publish: (book: Book) => Promise<unknown>,
	checks: Pick<CheckRunner, "wake" | "stop">,
	guard?: Parameters<OwnerStanding>[0],
): Operations {
	function manager<T>(
		operation: Work<T>,
		target: { taskId: string } | { id: string } | undefined,
		mode: "read" | "write" | "confirm" | "schedule" = "write",
	) {
		return transaction(async (tx, actor) => {
			if (!actor.manager) throw new TaskLedgerError("denied");
			let staleSchedule = false;
			if (guard || mode !== "read") {
				if (!target || actor.agent !== null)
					throw new TaskLedgerError("denied");
				const locator =
					"taskId" in target
						? tx`${target.taskId}`
						: tx`(SELECT task_id FROM ledger_standing_requests
					WHERE id=${target.id} AND team_id=${actor.team} AND owner_id=${actor.owner})`;
				// A request id never substitutes for the task whose source the surface checked.
				const [task] =
					await tx`SELECT version, standing_request_id FROM ledger_tasks
					WHERE team_id=${actor.team} AND owner_id=${actor.owner} AND id=${locator}
					${guard ? tx`AND id=${guard.taskId}` : tx``}
					${mode === "read" ? tx`FOR SHARE` : tx`AND status='open' FOR UPDATE`}`;
				if (!task) throw new TaskLedgerError("denied");
				if (guard && mode === "schedule")
					staleSchedule =
						!guard.schedule ||
						guard.schedule.id !== task.standing_request_id ||
						guard.schedule.taskVersion !== task.version;
			}
			const lock = async () => {
				if (
					!(await lockOwner(tx, actor.owner, identity)) ||
					(guard && !(await guard.checkSession(tx)))
				)
					throw new TaskLedgerError("denied");
			};
			// Only a decision also locks assignment definitions. Stage that
			// transfer before locking the owner, login and original draft source.
			// A rejected revision needs the same proof as a successful transfer.
			const transferring = guard && mode === "confirm";
			if (!transferring) await lock();
			if (guard?.veto()) throw new TaskLedgerError("denied");
			if (staleSchedule) throw new TaskLedgerError("conflict");
			const value = await operation(tx, actor).catch((error: unknown) => {
				if (transferring && error instanceof TaskLedgerError) return error;
				throw error;
			});
			if (transferring) await lock();
			if (guard?.veto()) throw new TaskLedgerError("denied");
			if (value instanceof TaskLedgerError) throw value;
			return value;
		});
	}
	const reads: Operations = {
		async standingSchedules(taskId) {
			required(taskId);
			return manager(
				(tx, actor) => readTimings(tx, actor, taskId),
				{ taskId },
				"read",
			);
		},
		async standingSettings(taskId) {
			required(taskId);
			return manager(
				(tx, actor) => settings(tx, actor, taskId),
				{ taskId },
				"read",
			);
		},
		async standingRequest(id) {
			required(id);
			return manager(
				(tx, actor) => standingRecord(tx, actor, id),
				{ id },
				"read",
			);
		},
		async listStandingRequestsPage(input) {
			if (!input) throw new TaskLedgerError("invalid");
			const { taskId, query = "", limit, cursor } = input;
			if (taskId !== undefined) required(taskId);
			text(query);
			return manager(
				(tx, actor) =>
					inbox(
						tx,
						actor,
						taskId,
						query,
						limit,
						pages.open(
							actor,
							speaker,
							identity,
							{ taskId, query },
							limit,
							cursor,
						),
					),
				taskId === undefined ? undefined : { taskId },
				"read",
			);
		},
	};
	if (!host.campaigns) return reads;
	return {
		...reads,
		async changeStandingSchedule(taskId, slot, action) {
			required(taskId);
			const owner = await manager(
				async (tx, actor) => {
					await disableTiming(tx, actor, taskId, slot, action);
					return actor;
				},
				{ taskId },
				"schedule",
			);
			await publish(owner);
		},
		async confirmStanding(value) {
			if (!host.server.team.taskConversation?.withSubmission)
				throw new TaskLedgerError("denied");
			const input = confirmation(value);
			const { id, version } = input;
			let notify: Book | undefined;
			const result = await manager(
				(tx, actor) =>
					applyStanding(tx, actor, {
						kind: "confirm",
						id,
						version,
						input,
						host,
						changed: () => {
							notify = actor;
						},
					}),
				{ id },
				"confirm",
			);
			if (notify) await publish(notify);
			return result;
		},
		async proposeStanding(input) {
			const proposal = {
				reason: required(input?.reason),
				suggestedSchedule: required(input.suggestedSchedule),
				futureWork: required(input.futureWork),
			};
			const receipt = await transaction((tx, actor) =>
				campaign.run(tx, actor, "write", async (tx, worker) => {
					if (worker.manager) throw new TaskLedgerError("denied");
					const { taskId, conversationId } = worker;
					const { id } = await applyStanding(tx, worker, {
						kind: "propose",
						taskId,
						conversationId,
						proposal,
					});
					return { id, taskId, conversationId };
				}),
			);
			checks.wake();
			return receipt;
		},
		async requestStanding(input) {
			const taskId = required(input?.taskId);
			const key = required(input.requestId);
			if (
				!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
					key,
				)
			)
				throw new TaskLedgerError("invalid");
			const conversationId =
				input.conversationId === undefined
					? null
					: required(input.conversationId);
			const request = await manager(
				(tx, actor) =>
					applyStanding(tx, actor, {
						kind: "initiate",
						taskId,
						key,
						conversationId,
					}),
				{ taskId },
			);
			checks.wake();
			return request;
		},
		async dismissStanding(input, kind) {
			const id = required(input?.id);
			const version = input.version;
			if (
				!Number.isSafeInteger(version) ||
				version < 1 ||
				(kind !== "refuse" && kind !== "cancel")
			)
				throw new TaskLedgerError("invalid");
			let notify: Book | undefined;
			const result = await manager(
				(tx, actor) =>
					applyStanding(tx, actor, {
						kind,
						id,
						version,
						host,
						changed: () => {
							notify = actor;
						},
					}),
				{ id },
				"confirm",
			);
			checks.stop(id);
			if (notify) await publish(notify);
			return result;
		},
	};
}
