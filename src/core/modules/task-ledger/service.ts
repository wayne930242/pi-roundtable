import type { SQL, TransactionSQL } from "bun";
import {
	type Actor,
	type Book,
	bindActor,
	generation,
	type LedgerHost,
} from "./access.ts";
import { applyChange, command, createTask, text } from "./commands.ts";
import {
	type TaskLedger,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskRunLease,
} from "./ledger.ts";
import {
	currentSession,
	detail,
	link,
	listTasks,
	type TaskRow,
	visible,
} from "./reads.ts";
import type { CardEvent } from "./status-flow.ts";
import { project, projectAvailability, statusCards } from "./status-store.ts";

export function ledgerService(sql: SQL, host: LedgerHost) {
	const listeners = new Set<(book: Book) => Promise<void>>();
	const publish = (book: Book) =>
		Promise.allSettled([...listeners].map((notify) => notify(book)));
	async function availability(tx: TransactionSQL, team: string, name: string) {
		const owners = await projectAvailability(tx, team, name);
		return async () => {
			await Promise.all([...owners].map((owner) => publish({ team, owner })));
		};
	}
	function view(authorize: ReturnType<typeof bindActor>): TaskLedgerView {
		async function run<T>(
			operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
		): Promise<T> {
			// The identity service can need this same pool. Do not hold a connection waiting for it.
			const verify = await authorize();
			return sql.begin(async (tx) => operation(tx, await verify(tx)));
		}
		async function write<T>(
			operation: (
				tx: TransactionSQL,
				actor: Actor,
			) => Promise<{ result: T; changed: boolean }>,
		) {
			const { result, changed, actor } = await run(async (tx, actor) => ({
				...(await operation(tx, actor)),
				actor,
			}));
			// Invalidate only after commit. A listener must not hold up a turn on network I/O.
			if (changed) await publish(actor);
			return result;
		}
		async function resolve(
			tx: TransactionSQL,
			actor: Actor,
			id: string,
			lock: "read" | "write",
		) {
			if (!actor.manager) throw new TaskLedgerError("denied");
			const row = await currentSession(tx, actor, id, lock);
			if (
				!row ||
				(await generation(tx, host, actor.team, row.session_agent)) !==
					row.assignee_generation
			)
				return undefined;
			return link(row.id, row);
		}
		return {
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
				return write((tx, actor) =>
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
			async resolveSession(conversationId) {
				text(conversationId);
				return run((tx, actor) => resolve(tx, actor, conversationId, "read"));
			},
			async startRun(conversationId): Promise<TaskRunLease> {
				text(conversationId);
				const lease = crypto.randomUUID();
				const report = (event: CardEvent) =>
					write(async (tx, actor) => {
						if (!(await resolve(tx, actor, conversationId, "write"))) {
							if (event.kind === "start")
								throw new TaskLedgerError("not-found");
							return { result: false, changed: false };
						}
						const outcome = await project(tx, actor, conversationId, event);
						return {
							result: outcome !== "stale",
							changed: outcome === "changed",
						};
					});
				await report({ kind: "start", lease });
				return {
					update: (sequence, status) =>
						report({ kind: "update", lease, sequence, status }),
					finish: (sequence, status) =>
						report({ kind: "finish", lease, sequence, status }),
				};
			},
			statusCards: () => run(statusCards),
			async onStatusChange(listener) {
				const manager = () =>
					run(async (_tx, actor) => {
						if (!actor.manager) throw new TaskLedgerError("denied");
						return actor;
					});
				const { owner, team } = await manager();
				const notify = async (book: Book) => {
					if (book.owner !== owner || book.team !== team) return;
					const current = await manager();
					if (
						current.owner !== owner ||
						current.team !== team ||
						!listeners.has(notify)
					)
						return;
					// Reconcile from statusCards on reconnect even when a hint was missed.
					void Promise.resolve(listener()).catch(() => {});
				};
				listeners.add(notify);
				return () => {
					listeners.delete(notify);
				};
			},
		};
	}
	const ledger: TaskLedger = {
		forOwner: (speaker) => view(bindActor(host, speaker)),
		forTurn: (turn) => view(bindActor(host, turn.speaker, turn)),
	};
	return { ledger, availability };
}
