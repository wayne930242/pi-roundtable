import type { SQL, TransactionSQL } from "bun";
import { bindTaskHistory } from "../../domain/task-history.ts";
import { type Actor, bindActor, type LedgerHost } from "./access.ts";
import { applyChange, command, createTask, text } from "./commands.ts";
import { history, historyFile } from "./history-reads.ts";
import { historyWriter } from "./history-writes.ts";
import {
	type TaskLedger,
	TaskLedgerError,
	type TaskLedgerView,
} from "./ledger.ts";
import {
	currentSession,
	detail,
	link,
	listTasks,
	type TaskRow,
	visible,
} from "./reads.ts";

export function ledgerService(sql: SQL, host: LedgerHost): TaskLedger {
	function view(authorize: ReturnType<typeof bindActor>): TaskLedgerView {
		async function run<T>(
			operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
		): Promise<T> {
			// The identity service can need this same pool. Do not hold a connection waiting for it.
			const verify = await authorize();
			return sql.begin(async (tx) => operation(tx, await verify(tx)));
		}
		const scoped: TaskLedgerView = {
			async create(input = {}) {
				const values = {
					title: text(input.title ?? ""),
					description: text(input.description ?? ""),
					assignee: input.assignee == null ? null : text(input.assignee),
				};
				return run((tx, actor) => createTask(tx, host, actor, values));
			},
			async change({ id, version }, input) {
				const change = command(input);
				text(id);
				if (!Number.isSafeInteger(version) || version < 1)
					throw new TaskLedgerError("invalid");
				return run((tx, actor) =>
					applyChange(tx, host, actor, id, version, change),
				);
			},
			async get(id) {
				text(id);
				return run(async (tx, actor) => {
					const [row]: TaskRow[] = await tx`
						SELECT t.* FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${id} FOR SHARE`;
					return row && detail(tx, actor, row);
				});
			},
			async list({ query = "", status } = {}) {
				text(query);
				if (
					status !== undefined &&
					!["open", "completed", "archived"].includes(status)
				)
					throw new TaskLedgerError("invalid");
				return run((tx, actor) => listTasks(tx, actor, query, status ?? null));
			},
			history(conversationId, { after, limit = 25 } = {}) {
				return run((tx, actor) =>
					history(tx, actor, conversationId, after, limit),
				);
			},
			historyFile(conversationId, fileId) {
				return run((tx, actor) =>
					historyFile(tx, actor, conversationId, fileId),
				);
			},
			async resolveSession(conversationId) {
				text(conversationId);
				return run(async (tx, actor) => {
					const row = await currentSession(tx, host, actor, conversationId);
					return row && link(row.id, row);
				});
			},
		};
		bindTaskHistory(scoped, historyWriter(host, run));
		return scoped;
	}
	return {
		forOwner: (speaker) => view(bindActor(host, speaker)),
		forTurn: (turn) => view(bindActor(host, turn.speaker, turn)),
	};
}
