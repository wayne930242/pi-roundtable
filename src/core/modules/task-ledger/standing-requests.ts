import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import {
	type Actor,
	type Book,
	generation,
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

type OwnerStanding = NonNullable<TaskLedgerView["ownerStanding"]>;
type Operations = ReturnType<OwnerStanding> &
	Pick<TaskLedgerView, "proposeStanding">;
type Proposal = Parameters<NonNullable<Operations["proposeStanding"]>>[0];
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
}

type Event =
	| Review
	| {
			kind: "propose";
			taskId: string;
			conversationId: string;
			proposal: Proposal;
	  }
	| {
			kind: "initiate";
			taskId: string;
			conversationId: string | null;
			key: string;
	  }
	| { kind: Decision; id: string; version: number }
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

/** Called after taking the same task lock as todo and closing writes. The
 * submitted unfinished list and the worker's own item visibility are irrelevant. */
export async function checkStandingClosing(
	tx: TransactionSQL,
	conversationId: string,
) {
	const [held] = await tx`SELECT 1 FROM ledger_standing_requests r
		JOIN ledger_tasks t ON t.id=r.task_id AND t.team_id=r.team_id AND t.owner_id=r.owner_id
		WHERE r.conversation_id=${conversationId} AND t.standing_request_id IS NULL
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)
		AND EXISTS (SELECT 1 FROM ledger_todos i WHERE i.conversation_id=r.conversation_id AND i.result IS NULL)
		LIMIT 1`;
	if (held) throw new TaskLedgerError("transition");
}

/** Never replace a proposal, infer an origin, or revive an already spent request.
 * Only the submitting campaign's own identical payload is a worker replay. */
async function previous(
	tx: TransactionSQL,
	actor: Actor,
	event: Extract<Event, { taskId: string }>,
) {
	const { taskId, conversationId } = event;
	const replay =
		event.kind === "initiate"
			? tx`r.owner_key=${event.key}`
			: tx`r.owner_key IS NULL AND r.conversation_id=${conversationId} AND r.reason=${event.proposal.reason}
			AND r.suggested_schedule=${event.proposal.suggestedSchedule} AND r.future_work=${event.proposal.futureWork}`;
	const [match]: { id: string; conversationId: string | null }[] =
		await tx`SELECT r.id, r.conversation_id AS "conversationId"
		FROM ledger_standing_requests r WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner}
		AND r.task_id=${taskId} AND ${replay}`;
	if (match) {
		if (match.conversationId !== conversationId)
			throw new TaskLedgerError("conflict");
		return match.id;
	}
	const [standing] =
		await tx`SELECT 1 FROM ledger_tasks WHERE team_id=${actor.team}
		AND owner_id=${actor.owner} AND id=${taskId} AND standing_request_id IS NOT NULL`;
	if (standing) throw new TaskLedgerError("transition");
	const [pending] = await tx`SELECT 1 FROM ledger_standing_requests r
		WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner} AND r.task_id=${taskId}
		AND r.conversation_id IS NOT DISTINCT FROM ${conversationId}
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)`;
	if (pending) throw new TaskLedgerError("conflict");
	if (conversationId !== null) {
		const [open] =
			await tx`SELECT 1 FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId}
			AND e.conversation_id=${conversationId}
			AND NOT EXISTS (SELECT 1 FROM ledger_campaign_closings WHERE conversation_id=${conversationId})`;
		if (!open) throw new TaskLedgerError("transition");
	}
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
				: await generation(tx, event.host, actor.team, assignee);
		if (birth === undefined) throw new TaskLedgerError("invalid");
		await tx`INSERT INTO ledger_standing_reviews
			(request_id,agent,generation,task_version,duplicate_check,document,assignee,assignee_generation,schedules)
			VALUES (${id},${actor.agent},${actor.generation},${taskVersion},${duplicateCheck},${document},
				${assignee},${birth},${schedules}::jsonb)`;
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

export function standingOperations(
	host: LedgerHost,
	campaign: ReturnType<typeof campaignAccess>,
	transaction: <T>(operation: Work<T>) => Promise<T>,
	pages: PageCursors<StandingPosition>,
	speaker: string | undefined,
	identity: IdentityRef | undefined,
	publish: (book: Book) => Promise<unknown>,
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
			// Only confirmation also locks assignment definitions. Stage that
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
			return transaction((tx, actor) =>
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
			return manager(
				(tx, actor) =>
					applyStanding(tx, actor, {
						kind: "initiate",
						taskId,
						key,
						conversationId,
					}),
				{ taskId },
			);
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
			return manager(
				(tx, actor) => applyStanding(tx, actor, { kind, id, version }),
				{ id },
			);
		},
	};
}
