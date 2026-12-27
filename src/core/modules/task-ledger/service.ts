import type { SQL, TransactionSQL } from "bun";
import type { QueuePort } from "../../contract/channels.ts";
import { bindTaskPlaces } from "../../domain/task-background.ts";
import { bindTaskHistory } from "../../domain/task-history.ts";
import {
	bindTaskTurnGuard,
	markTaskLease,
} from "../../domain/task-turn-guard.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { bindStandingSchedules } from "../schedules/standing.ts";
import {
	type Actor,
	type Book,
	bindActor,
	coordinatorIdentity,
	guardChange,
	type LedgerHost,
} from "./access.ts";
import { reconcileApprovals } from "./approval-status.ts";
import type { Arrival } from "./arrivals.ts";
import { campaignAccess } from "./campaign-access.ts";
import { closingOperations } from "./campaign-closings.ts";
import { type CampaignView, campaignReader } from "./campaign-context.ts";
import { CampaignPages } from "./campaign-pages.ts";
import { readCampaign } from "./campaigns.ts";
import {
	applyChange,
	checkRevision,
	command,
	createTask,
	deferTask,
	listFilters,
	text,
} from "./commands.ts";
import { CompletedTodos } from "./completed-todos.ts";
import { coordinatorTodoTool } from "./coordinator-todo.ts";
import { checkOpening, type Opening } from "./draft-admission.ts";
import { entryHooks } from "./entry-hooks.ts";
import { archiveSweep } from "./heartbeat.ts";
import { history, historyFile } from "./history-reads.ts";
import { historyWriter } from "./history-writes.ts";
import { taskInbox } from "./inbox.ts";
import { type OwnerWebhookView, ownerWebhooks } from "./inbox-hooks.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TaskLedger } from "./ledger-port.ts";
import type { TaskRunLease } from "./ledger-status.ts";
import { PageCursors, TaskPages } from "./list-pages.ts";
import { ownWork } from "./own-work.ts";
import {
	detail,
	link,
	listTasks,
	managerSession,
	type TaskRow,
	visible,
} from "./reads.ts";
import { lostRuns, runnerRecovery } from "./recovery.ts";
import { standingDispatch } from "./standing-dispatch.ts";
import type { StandingPosition } from "./standing-records.ts";
import { standingOperations } from "./standing-requests.ts";
import { standingRows } from "./standing-rows.ts";
import type { CardEvent } from "./status-flow.ts";
import { project, projectAvailability, statusCards } from "./status-store.ts";
import { taskClaim } from "./task-claim.ts";
import { ledgerPlaces } from "./task-places.ts";
import { ownerBoard, todoAccess } from "./todo-access.ts";
import { boardAssignments } from "./todo-assignments.ts";
import { todoDispatch } from "./todo-dispatch.ts";
import { todoOperations } from "./todos.ts";
import {
	beginPublication,
	claimPublication,
	reopen,
	turnGuard,
} from "./turn-requests.ts";
import { draft, draftStarter, messageStarter } from "./work-drafts.ts";

export function ledgerService(sql: SQL, host: LedgerHost) {
	const pages = new TaskPages();
	const campaignPages = new CampaignPages();
	const closingPages = new PageCursors<string>();
	const standingPages = new PageCursors<StandingPosition>();
	const todoPages = new PageCursors<string>();
	const completed = new CompletedTodos();
	const dispatch = todoDispatch(sql, host);
	const listeners = new Set<(book: Book) => Promise<void>>();
	const publish = (book: Book) =>
		Promise.allSettled([...listeners].map((notify) => notify(book)));
	const recovery = runnerRecovery(sql, host, publish);
	const unattended = (speaker: Speaker, source: Opening | Arrival) =>
		view(bindActor(host, speaker), speaker.id, speaker, source);
	const inbox = taskInbox(sql, host, publish, recovery.start, unattended);
	async function availability(tx: TransactionSQL, team: string, name: string) {
		const owners = await projectAvailability(tx, team, name);
		return async () => {
			await Promise.all([...owners].map((owner) => publish({ team, owner })));
		};
	}
	function view(
		authorize: ReturnType<typeof bindActor>,
		speakerId: string | undefined,
		owner?: Speaker & { identity?: IdentityRef },
		source?: Opening | Arrival,
		campaignOnly?: Pick<ToolTurn, "signal">,
		turn?: Parameters<TaskLedger["forTurn"]>[0],
	): CampaignView & OwnerWebhookView {
		const arrival = source && "message" in source ? source : undefined;
		const opening = source && "lease" in source ? source : undefined;
		const itemTurn = turn && dispatch.bind(turn);
		const identity = owner?.identity;
		const readerLogin =
			turn?.speaker?.id && !turn.agent?.task
				? coordinatorIdentity(turn.channel, turn.speaker)
				: identity;
		async function lockTaskReader(tx: TransactionSQL, actor: Actor) {
			const login = actor.manager ? readerLogin : identity;
			if (actor.manager && !(await lockOwner(tx, actor.owner, login)))
				throw new TaskLedgerError("denied");
			return login;
		}
		const campaign = campaignAccess(ledger, campaignOnly?.signal);
		type Operation<T> = (tx: TransactionSQL, actor: Actor) => Promise<T>;
		async function transaction<T>(operation: Operation<T>): Promise<T> {
			// A dedicated item invocation is not a task actor, even for the coordinator.
			if (itemTurn) throw new TaskLedgerError("denied");
			// The identity service can need this same pool. Do not hold a connection waiting for it.
			const verify = await authorize();
			return sql.begin(async (tx) => operation(tx, await verify(tx)));
		}
		// Do not serve a stale linked login. Take this lock after the operation's
		// task and definition locks, as at admission, and before returning any data.
		function run<T>(operation: Operation<T>, lock: "read" | "write" = "write") {
			return transaction(async (tx, actor) => {
				if (campaignOnly) return campaign.run(tx, actor, lock, operation);
				const result = await operation(tx, actor);
				if (owner && !(await lockOwner(tx, actor.owner, identity)))
					throw new TaskLedgerError("denied");
				return result;
			});
		}
		async function write<T>(
			operation: Operation<{ result: T; changed: boolean }>,
			execute = transaction,
		) {
			const { result, changed, actor } = await execute(async (tx, actor) => ({
				...(await operation(tx, actor)),
				actor,
			}));
			// Invalidate only after commit. A listener must not hold up a turn on network I/O.
			if (changed) await publish(actor);
			return result;
		}
		// Only the issuing view can settle a recorded reply with this exact lease.
		const leases = new WeakMap<object, string>();
		const opener = (start: Opening) => view(authorize, speakerId, owner, start);
		const todos = todoAccess(
			transaction,
			campaign,
			todoPages,
			speakerId,
			identity,
			itemTurn,
		);
		const standing = (
			guard?: Parameters<NonNullable<TaskLedgerView["ownerStanding"]>>[0],
		) =>
			standingOperations(
				host,
				campaign,
				transaction,
				standingPages,
				speakerId,
				identity,
				publish,
				guard,
			);
		const scoped: CampaignView & OwnerWebhookView = {
			...(owner && { webhooks: ownerWebhooks(transaction, identity) }),
			...(campaignOnly && { campaignContext: campaignReader(todos) }),
			...todoOperations(host, todos),
			...dispatch.controls(todos, speakerId, identity),
			...(owner &&
				host.campaigns && {
					ownerCompletedTodos: completed.bind(transaction, speakerId, identity),
				}),
			...(owner && {
				ownerTodos(input) {
					const guard = {
						taskId: input.taskId,
						conversationId: input.conversationId,
						checkSession: input.checkSession.bind(input),
						recheck: input.recheck.bind(input),
						veto: input.veto.bind(input),
					};
					const run = ownerBoard(todos, guard);
					const {
						reportTodo: _report,
						completeTodo: _complete,
						...operations
					} = todoOperations(host, run);
					return {
						...operations,
						assignments: boardAssignments(run, guard),
						...dispatch.controls(run, speakerId, identity, guard),
					};
				},
			}),
			...standing(),
			...(owner &&
				host.campaigns &&
				host.server.team.taskConversation?.withSubmission && {
					ownerStandingRows: standingRows(transaction, identity),
					ownerStanding(input) {
						const { proposeStanding: _propose, ...operations } = standing({
							taskId: input.taskId,
							...(input.schedule && { schedule: { ...input.schedule } }),
							checkSession: input.checkSession.bind(input),
							veto: input.veto.bind(input),
						});
						return operations;
					},
				}),
			...closingOperations(
				host,
				campaign,
				transaction,
				closingPages,
				speakerId,
				identity,
			),
			startDraft: draftStarter(sql, host, owner, opener),
			...(host.campaigns && {
				startNextCampaign: draftStarter(sql, host, owner, opener, true),
				startCampaign: messageStarter(sql, host, owner, opener),
			}),
			...campaignPages.view(transaction, speakerId, identity),
			campaign(conversationId, taskId) {
				text(conversationId);
				if (taskId !== undefined) text(taskId);
				return run(
					(tx, actor) => readCampaign(tx, actor, conversationId, taskId),
					"read",
				);
			},
			async create(input = {}, checkSource) {
				const values = {
					title: text(input.title ?? ""),
					description: text(input.description ?? ""),
					assignee: input.assignee == null ? null : text(input.assignee),
				};
				const work = draft(input.work);
				return run(async (tx, actor) => {
					const task = await createTask(tx, host, actor, values, work);
					if (checkSource && (await checkSource(tx, task.id)) !== true)
						throw new TaskLedgerError("denied");
					return task;
				});
			},
			async defer(input) {
				const title = text(input?.title);
				const description = text(input.description ?? "");
				if (!title.trim()) throw new TaskLedgerError("invalid");
				return run((tx, actor) => deferTask(tx, actor, title, description));
			},
			async change({ id, version }, input, guard) {
				const change = command(input);
				checkRevision(id, version);
				const apply = (tx: TransactionSQL, actor: Actor) =>
					applyChange(tx, host, actor, id, version, change);
				const result = await (guard
					? write(guardChange(apply, guard, identity))
					: write(apply, run));
				if (change.kind === "assign" || change.kind === "reopen") inbox.scan();
				return result;
			},
			async get(id) {
				text(id);
				return run(async (tx, actor) => {
					const [row]: TaskRow[] = await tx`
						SELECT t.* FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${id} FOR SHARE`;
					// Owner views are already checked by run. A coordinator turn has no owner view.
					if (turn) await lockTaskReader(tx, actor);
					return row && detail(tx, actor, row);
				}, "read");
			},
			async list(filter) {
				const { query, status, previews } = listFilters(filter);
				return (
					await run((tx, actor) =>
						listTasks(tx, actor, query, status, previews),
					)
				).tasks;
			},
			async listPage(input) {
				if (!input) throw new TaskLedgerError("invalid");
				const { limit, cursor } = input;
				const filters = listFilters(input);
				return transaction(async (tx, actor) => {
					// This read takes no task locks. Pin the linked login before matching any rows.
					const login = await lockTaskReader(tx, actor);
					return pages.read(
						tx,
						actor,
						speakerId,
						login,
						filters,
						limit,
						cursor,
					);
				});
			},
			history(conversationId, range = {}) {
				return run((tx, actor) =>
					history(tx, host, actor, conversationId, range),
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
				return write(
					(tx, actor) => reopen(tx, host, actor, id, version, conversationId),
					run,
				);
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
						if (event.kind === "start") {
							if (owner && !(await lockOwner(tx, actor.owner, identity)))
								throw new TaskLedgerError("denied");
							if (
								!issued &&
								(row.campaign_enabled ||
									row.work?.initial?.conversationId === conversationId ||
									row.campaign_document !== null)
							)
								await checkOpening(tx, conversationId);
							await beginPublication(tx, host, row, issued);
						}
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
					finish: (sequence, status, failure) =>
						report({ kind: "finish", lease, sequence, status, failure }),
				};
				markTaskLease(handle);
				leases.set(handle, lease);
				return handle;
			},
			async statusCards(options) {
				const read = (tx: TransactionSQL, actor: Actor) =>
					statusCards(tx, actor, options?.requests === true);
				const snapshot = await run(async (tx, actor) => {
					if (!actor.manager) throw new TaskLedgerError("denied");
					await reconcileApprovals(tx, host, actor);
					const lost = await lostRuns(tx, actor.team, actor.owner);
					return lost.length ? { lost } : { cards: await read(tx, actor) };
				});
				if (snapshot.cards) return snapshot.cards;
				// Release the reader's locks and connection before taking any task lock.
				await recovery.recover(snapshot.lost, identity);
				return run(read);
			},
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
				return () => listeners.delete(notify);
			},
		};
		bindTaskHistory(
			scoped,
			historyWriter(host, write, leases, opening, identity, arrival),
		);
		bindTaskTurnGuard(
			scoped,
			turnGuard(
				host,
				ledger,
				scoped,
				leases,
				transaction,
				write,
				inbox.main,
				identity,
				opening,
				arrival,
			),
		);
		return scoped;
	}
	const ledger: TaskLedger = {
		...ownWork(sql, host),
		incoming: inbox.incoming,
		entryHooks: entryHooks(host),
		forOwner: (speaker) =>
			view(
				bindActor(host, speaker),
				speaker?.id,
				speaker && {
					...speaker,
					identity: speaker.identity && { ...speaker.identity },
				},
			),
		forTurn: (turn) =>
			view(
				bindActor(host, turn.speaker, turn),
				turn.speaker?.id,
				undefined,
				undefined,
				undefined,
				turn,
			),
	};
	bindTaskPlaces(ledger, ledgerPlaces(sql, host));
	if (host.campaigns)
		bindStandingSchedules(ledger, standingDispatch(sql, host, unattended));
	// Campaign tools require a live campaign for ordinary task reads and progress too.
	// Keep this factory private to the plugin, not on the public task ledger.
	function forCampaignTurn(turn: ToolTurn) {
		if (!turn.agent?.task) throw new TaskLedgerError("denied");
		return view(
			bindActor(host, turn.speaker, turn),
			turn.speaker?.id,
			undefined,
			undefined,
			turn,
		);
	}
	return {
		ledger,
		publish,
		forCampaignTurn: host.campaigns ? forCampaignTurn : undefined,
		coordinatorTodo: host.campaigns
			? coordinatorTodoTool(sql, host, ledger, dispatch)
			: undefined,
		itemChannel: dispatch.itemChannel,
		availability,
		inbox: inbox.service,
		background: (queue: Pick<QueuePort, "closed">) =>
			taskClaim(sql, host, queue, unattended, recovery.start),
		recover: recovery.start,
		sweep: archiveSweep(sql, host, publish),
	};
}
