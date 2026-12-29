import type { TransactionSQL } from "bun";
import type { IdentityRef } from "../../identity/principal-types.ts";
import {
	type Actor,
	assignmentGeneration,
	type Book,
	guardChange,
	type LedgerHost,
} from "./access.ts";
import { applyChange, checkRevision, text } from "./commands.ts";
import { type LedgerTask, TaskLedgerError } from "./ledger.ts";
import { detail, type TaskRow } from "./reads.ts";
import { ReplacedSuggestion } from "./standing-transfer.ts";
import type { TaskChecksView } from "./task-check-port.ts";
import { type CheckRow, lockCheck } from "./task-check-records.ts";
import type { CheckRunner } from "./task-check-runner.ts";

type OwnerCheck = NonNullable<TaskChecksView["ownerCheck"]>;
type Decision = Parameters<ReturnType<OwnerCheck>["confirm"]>[0];

interface Held {
	tx: TransactionSQL;
	actor: Actor;
	task: TaskRow;
	check: CheckRow & { open: boolean };
}
interface Outcome {
	result: LedgerTask;
	/** The coordinator has something to do. */
	wake?: true;
	/** Its turn has nothing to do any more. */
	stop?: true;
	/** Another page of the owner, or a status card, has to hear of it. */
	changed?: true;
}

function snapshot(input: Decision): Decision {
	checkRevision(input?.id, input?.version);
	const { id, version, taskVersion } = input;
	checkRevision(id, taskVersion);
	const document = text(input.document);
	if (!document.trim() || Buffer.byteLength(document) > 1024 * 1024)
		throw new TaskLedgerError("invalid");
	return {
		id,
		version,
		taskVersion,
		title: text(input.title),
		document,
		assignee: input.assignee === null ? null : text(input.assignee),
	};
}

/** The task's own archive, in the transaction that drops the request it was made with. */
export async function archiveUnstarted(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	taskId: string,
	requestId: string,
) {
	const [task] =
		await tx`SELECT t.version FROM ledger_task_checks k JOIN ledger_tasks t
		ON t.team_id=k.team_id AND t.owner_id=k.owner_id AND t.id=k.task_id
		WHERE k.request_id=${requestId} AND k.fresh AND t.id=${taskId} AND t.status='open'`;
	if (!task) return false;
	await applyChange(tx, host, actor, taskId, task.version, { kind: "archive" });
	return true;
}

/** The owner's side of a check. A replay of the decision that was made answers with the task as it is now. */
export function ownerChecks(
	host: LedgerHost,
	transaction: <T>(
		operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) => Promise<T>,
	identity: IdentityRef | undefined,
	runner: Pick<CheckRunner, "wake" | "stop">,
	publish: (book: Book) => Promise<unknown>,
): OwnerCheck {
	return (input) => {
		const taskId = text(input.taskId);
		const guard = {
			lock: input.checkSession.bind(input),
			veto: input.veto.bind(input),
		};
		async function decide(
			id: string,
			operation: (held: Held) => Promise<Outcome>,
		) {
			const { result, wake, stop, changed, book } = await transaction(
				guardChange(
					async (tx, actor) => {
						const [task]: TaskRow[] =
							await tx`SELECT t.* FROM ledger_tasks t WHERE t.team_id=${actor.team}
						AND t.owner_id=${actor.owner} AND t.id=${taskId} FOR UPDATE`;
						const check = task && (await lockCheck(tx, id));
						if (
							!check ||
							check.team !== actor.team ||
							check.owner !== actor.owner ||
							check.taskId !== taskId
						)
							throw new TaskLedgerError("denied");
						return {
							...(await operation({ tx, actor, task, check })),
							book: actor,
						};
					},
					guard,
					identity,
				),
			);
			if (stop) runner.stop(id);
			if (wake) runner.wake();
			if (changed) await publish(book);
			return result;
		}
		return {
			async confirm(value) {
				const input = snapshot(value);
				return decide(input.id, async ({ tx, actor, task, check }) => {
					if (check.requestId) throw new TaskLedgerError("invalid");
					if (
						check.state === "confirmed" &&
						input.version === check.version - 1
					) {
						const [same] = await tx`SELECT 1 FROM ledger_task_checks
							WHERE id=${check.id} AND decision=${input}::jsonb`;
						if (!same) throw new TaskLedgerError("conflict");
						return { result: await detail(tx, actor, task) };
					}
					if (task.status !== "open") throw new TaskLedgerError("transition");
					if (
						check.state !== "reviewed" ||
						check.version !== input.version ||
						task.version !== input.taskVersion
					)
						throw new TaskLedgerError("conflict");
					const { assignee } = input;
					const birth =
						assignee === null
							? null
							: await assignmentGeneration(tx, host, actor.team, assignee);
					if (
						assignee !== null &&
						assignee === check.assignee &&
						birth !== check.assigneeGeneration
					)
						throw new ReplacedSuggestion();
					if (assignee === task.assignee && birth !== task.assignee_generation)
						throw new TaskLedgerError("invalid");
					await tx`UPDATE ledger_task_checks SET state='confirmed', version=version+1, decision=${input}::jsonb
						WHERE id=${check.id}`;
					let { version } = task;
					if (assignee !== task.assignee)
						version = (
							await applyChange(tx, host, actor, taskId, version, {
								kind: "assign",
								agent: assignee,
							})
						).result.version;
					const { result } = await applyChange(
						tx,
						host,
						actor,
						taskId,
						version,
						{
							kind: "edit",
							title: input.title,
							description: input.document,
						},
					);
					return { result, changed: true };
				});
			},
			async cancel({ id, version }) {
				checkRevision(id, version);
				return decide(id, async ({ tx, actor, task, check }) => {
					if (check.requestId) throw new TaskLedgerError("invalid");
					if (check.state === "cancelled" && version === check.version - 1)
						return { result: await detail(tx, actor, task) };
					if (!check.open || check.version !== version)
						throw new TaskLedgerError("conflict");
					await tx`UPDATE ledger_task_checks SET state='cancelled', version=version+1, lease=NULL,
						lease_until=NULL, failure=NULL WHERE id=${id}`;
					const result =
						task.status === "archived"
							? await detail(tx, actor, task)
							: (
									await applyChange(tx, host, actor, taskId, task.version, {
										kind: "archive",
									})
								).result;
					return { result, stop: true, changed: true };
				});
			},
			async retry({ id, version }) {
				checkRevision(id, version);
				return decide(id, async ({ tx, actor, task, check }) => {
					if (check.open && version === check.version - 1)
						return { result: await detail(tx, actor, task) };
					if (
						!check.open ||
						check.state !== "failed" ||
						check.version !== version
					)
						throw new TaskLedgerError("conflict");
					if (task.status !== "open") throw new TaskLedgerError("transition");
					await tx`UPDATE ledger_task_checks SET state='queued', version=version+1, attempts=0, failure=NULL
						WHERE id=${id}`;
					return {
						result: await detail(tx, actor, task),
						wake: true,
						changed: true,
					};
				});
			},
		};
	};
}
