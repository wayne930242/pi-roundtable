import type { SQL, TransactionSQL } from "bun";
import { bindTaskHistory } from "../../domain/task-history.ts";
import { bindTaskTurnGuard } from "../../domain/task-turn-guard.ts";
import { type Actor, type Book, bindActor, type LedgerHost } from "./access.ts";
import {
	applyChange,
	command,
	createTask,
	deferTask,
	text,
} from "./commands.ts";
import { archiveSweep } from "./heartbeat.ts";
import { history, historyFile } from "./history-reads.ts";
import { historyWriter } from "./history-writes.ts";
import {
	type TaskLedger,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskRunLease,
} from "./ledger.ts";
import {
	detail,
	link,
	listTasks,
	managerSession,
	type TaskRow,
	visible,
} from "./reads.ts";
import type { CardEvent } from "./status-flow.ts";
import { project, projectAvailability, statusCards } from "./status-store.ts";
import {
	beginPublication,
	claimPublication,
	turnGuard,
} from "./turn-requests.ts";

function checkRevision(id: string, version: number) {
	text(id);
	if (!Number.isSafeInteger(version) || version < 1)
		throw new TaskLedgerError("invalid");
}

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
		// Only the issuing view can settle a recorded reply with this exact lease.
		const leases = new WeakMap<object, string>();
		const scoped: TaskLedgerView = {
			async create(input = {}) {
				const values = {
					title: text(input.title ?? ""),
					description: text(input.description ?? ""),
					assignee: input.assignee == null ? null : text(input.assignee),
				};
				return run((tx, actor) => createTask(tx, host, actor, values));
			},
			async defer(input) {
				const title = text(input?.title);
				const description = text(input.description ?? "");
				if (!title.trim()) throw new TaskLedgerError("invalid");
				return run((tx, actor) => deferTask(tx, actor, title, description));
			},
			async change({ id, version }, input) {
				const change = command(input);
				checkRevision(id, version);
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
			async list({ query = "", status, previews } = {}) {
				text(query);
				if (
					status !== undefined &&
					!["open", "completed", "archived"].includes(status)
				)
					throw new TaskLedgerError("invalid");
				return run((tx, actor) =>
					listTasks(tx, actor, query, status ?? null, previews === true),
				);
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
			async reopenSession({ id, version }, conversationId) {
				checkRevision(id, version);
				text(conversationId);
				return write(async (tx, actor) => {
					if (!actor.manager) throw new TaskLedgerError("denied");
					// Only this transaction sees the tentative reopen. The task remains locked
					// while managerSession checks the exact link and locks the live definition.
					// A refusal rolls back the revision, event and cards before any notification.
					const change = await applyChange(tx, host, actor, id, version, {
						kind: "reopen",
					});
					// Never lock a second task for a mismatched conversation.
					if (
						!change.result.sessions.some(
							(s) => s.conversationId === conversationId,
						)
					)
						throw new TaskLedgerError("conflict");
					const live = await managerSession(tx, host, actor, conversationId);
					if (live?.id !== id) throw new TaskLedgerError("conflict");
					return change;
				});
			},
			async resolveSession(conversationId) {
				text(conversationId);
				return run(async (tx, actor) => {
					const row = await managerSession(tx, host, actor, conversationId);
					return row && link(row.id, row);
				});
			},
			async startRun(conversationId): Promise<TaskRunLease> {
				text(conversationId);
				const issued = claimPublication(scoped, conversationId);
				const lease = issued?.lease ?? crypto.randomUUID();
				const report = (event: CardEvent) =>
					write(async (tx, actor) => {
						const row = await managerSession(
							tx,
							host,
							actor,
							conversationId,
							"write",
						);
						if (!row) {
							if (event.kind === "start")
								throw new TaskLedgerError("not-found");
							return { result: false, changed: false };
						}
						if (event.kind === "start")
							await beginPublication(tx, conversationId, row.version, issued);
						const outcome = await project(tx, actor, conversationId, event);
						return {
							result: outcome !== "stale",
							// A running-to-running takeover can replace the Stop target at the same revision.
							changed: outcome === "changed" || event.kind === "start",
						};
					});
				await report({ kind: "start", lease });
				const handle: TaskRunLease = {
					update: (sequence, status) =>
						report({ kind: "update", lease, sequence, status }),
					finish: (sequence, status) =>
						report({ kind: "finish", lease, sequence, status }),
				};
				leases.set(handle, lease);
				return handle;
			},
			statusCards: (options) =>
				run((tx, actor) => statusCards(tx, actor, options?.requests === true)),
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
		bindTaskHistory(scoped, historyWriter(host, write, leases));
		bindTaskTurnGuard(scoped, turnGuard(host, ledger, scoped, leases, run));
		return scoped;
	}
	const ledger: TaskLedger = {
		forOwner: (speaker) => view(bindActor(host, speaker)),
		forTurn: (turn) => view(bindActor(host, turn.speaker, turn)),
	};
	return { ledger, availability, sweep: archiveSweep(sql, host, publish) };
}
