import {
	type AgentDirectory,
	characterOf,
	isHelper,
	type LedgerTask,
	type Speaker,
	type TaskLedger,
	TaskLedgerError,
	type TaskSummary,
} from "pi-roundtable";
import type {
	TaskCreateInput,
	TaskDetailView,
	TaskSummaryView,
	TasksView,
	TaskWorkView,
} from "../api-types.ts";
import type { Authenticated, Authenticator } from "../auth/authenticator.ts";
import type { Gate } from "../gate.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";
import { taskWebhooks } from "../webhooks/task-routes.ts";
import { bodyOf, HttpError, optionalText } from "./api-http.ts";
import { CampaignHistory, supportsHistory } from "./campaign-history.ts";
import { CampaignPages } from "./campaign-pages.ts";
import { sessionCheck } from "./owner-task.ts";
import type { PurgeRoutes } from "./purge-routes.ts";
import { schedulePlaces } from "./schedule-places.ts";
import { standingList } from "./standing-list.ts";
import { StandingRoutes, supportsStanding } from "./standing-routes.ts";
import type { TaskConversations } from "./task-conversations.ts";
import {
	missing,
	nextRunOf,
	only,
	refusal,
	sessionView,
	taskUpdate,
	taskUuid,
} from "./task-http.ts";
import { TaskPages } from "./task-pages.ts";
import { createOnce } from "./task-requests.ts";
import { taskStatus } from "./task-status.ts";
import { supportsTodos, TodoRoutes } from "./todo-routes.ts";
import { type HandoffHost, WorkHandoff, workLogin } from "./work-handoff.ts";
import { workInput } from "./work-reference.ts";

function creation(body: Record<string, unknown>): TaskCreateInput {
	only(body, "title", "description", "assignee", "work", "requestId");
	return {
		...(body.requestId !== undefined && {
			requestId: taskUuid(body.requestId),
		}),
		...(body.work !== undefined && { work: workInput(body.work) }),
		title: optionalText(body, "title") ?? "",
		description: optionalText(body, "description") ?? "",
		assignee:
			body.assignee === null ? null : (optionalText(body, "assignee") ?? null),
	};
}

function summary(task: TaskSummary, work?: TaskWorkView): TaskSummaryView {
	return {
		...(work && { work }),
		id: task.id,
		version: task.version,
		title: task.title,
		description: task.description,
		status: task.status,
		...(task.standingPending && { standingPending: true as const }),
		...(task.standingDecision && { standingDecision: true as const }),
		...(task.standing && {
			standing: true as const,
			...(task.standingReview && { standingReview: task.standingReview }),
		}),
		...nextRunOf(task),
		assignee: task.assignee,
		assignmentVersion: task.assignmentVersion,
		handoff: task.handoff,
		progress: task.progress,
		createdAt: task.createdAt.toISOString(),
		updatedAt: task.updatedAt.toISOString(),
		sessions: task.sessions.map(sessionView),
	};
}

function detail(task: LedgerTask, work?: TaskWorkView): TaskDetailView {
	return {
		...summary(task, work),
		history: task.history.map(({ version, at, agent, change }) => ({
			version,
			at: at.toISOString(),
			agent,
			change,
		})),
	};
}

/** Metadata never starts a turn. Draft confirmation and session actions are explicit POSTs. */
export class TaskApi {
	readonly #pages = new TaskPages();
	readonly #campaigns = new CampaignPages();
	readonly #todos = new TodoRoutes();
	readonly #standing = new StandingRoutes();
	readonly #history = new CampaignHistory();

	constructor(
		private readonly ledger: TaskLedger,
		private readonly directory: Pick<AgentDirectory, "agents" | "isFixedEntry">,
		private readonly auth: Pick<Authenticator, "recheck">,
		private readonly gate: Pick<Gate, "required" | "onChanged">,
		private readonly conversations: TaskConversations,
		private readonly handoff?: HandoffHost,
		private readonly purges?: PurgeRoutes,
	) {}

	#watch(
		request: Request,
		admission: Authenticated,
		principalId: string,
		speakerId: string | undefined,
	) {
		const { actor, session, expiresAt, watchSession } = admission;
		let work = false;
		let freshExpiry: Date | undefined;
		const watchWork = (pin = true) => {
			if (
				!this.handoff ||
				(pin &&
					request.headers.get("x-task-principal") !==
						encodeURIComponent(principalId))
			)
				throw missing();
			work = true;
		};
		const provider = actor?.provider;
		const subject = actor?.subject;
		const login = watchSession?.();
		let changed = false;
		const off = this.gate.onChanged((id) => {
			if (id === principalId) changed = true;
		});
		// Keep watching through the core's last speaker, assignment and revision reads.
		const expired = () =>
			login?.veto() ||
			(freshExpiry !== undefined && !(freshExpiry.getTime() > Date.now())) ||
			(expiresAt !== undefined && expiresAt.getTime() <= Date.now()) ||
			(speakerId !== undefined &&
				(actor?.provider !== provider || actor?.subject !== subject));
		const identify = async () => {
			const checked = await this.auth.recheck({ actor, session });
			if (
				"refusal" in checked ||
				checked.visitor.tier !== "owner" ||
				checked.visitor.principal.id !== principalId ||
				(speakerId !== undefined && checked.visitor.speakerId !== speakerId)
			)
				throw missing();
			return checked.visitor;
		};
		const checkAccess = async (visitor: Authenticated["visitor"]) => {
			if ((await this.gate.required(viewerOf(visitor))).length) throw missing();
			if (work && this.handoff)
				freshExpiry = (await workLogin(this.handoff.host, request, admission))
					?.expiresAt;
			const current = await identify();
			if (expired()) throw missing();
			return current;
		};
		async function recheck(): Promise<void>;
		async function recheck<T>(read: () => Promise<T>): Promise<T>;
		async function recheck<T>(read?: () => Promise<T>) {
			let visitor = await identify();
			let result: T | undefined;
			do {
				changed = false;
				// A source or revision lookup can outlast a login. Local watches miss
				// verifier changes and a logout on another host, so check both sides.
				visitor = await checkAccess(visitor);
				if (read) {
					result = await read();
					if (expired()) throw missing();
					visitor = await checkAccess(visitor);
				}
			} while (changed);
			return result;
		}
		return {
			recheck,
			watchWork,
			veto: () => changed || expired(),
			close: () => {
				off();
				login?.close();
			},
		};
	}

	/** The tasks of these conversations, under the same login checks as the task list. */
	async schedulePlaces(
		request: Request,
		admission: Authenticated,
		owner: Speaker,
		conversationIds: readonly string[],
	) {
		const { principalId } = owner;
		const { recheck, close, watchWork } = this.#watch(
			request,
			admission,
			principalId,
			undefined,
		);
		try {
			// Verify the login itself again too, as the status read does.
			watchWork(false);
			const book = this.ledger.forOwner(owner);
			return await recheck(() =>
				schedulePlaces(book, this.directory, conversationIds),
			);
		} finally {
			close();
		}
	}

	async handle(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
		owner: Speaker,
	): Promise<Response> {
		const id = parts[2];
		if (id === "status" && (parts.length !== 3 || request.method !== "GET"))
			throw missing();
		// Status is scoped to the principal; the other routes also pin the original speaker.
		const { recheck, veto, close, watchWork } = this.#watch(
			request,
			admission,
			owner.principalId,
			id === "status" ? undefined : owner.id,
		);
		try {
			const { actor } = admission;
			const book = this.ledger.forOwner(
				actor && owner.id === `${actor.provider}:${actor.subject}`
					? {
							...owner,
							identity: { provider: actor.provider, subject: actor.subject },
						}
					: owner,
			);
			const handoffs = (paged = false, pin = true) => {
				watchWork(pin);
				if (!this.handoff) throw missing();
				return new WorkHandoff(
					this.handoff,
					request,
					admission,
					book,
					paged,
					pin ? "required" : "optional",
				);
			};
			const conversation = {
				owner,
				book,
				recheck,
				veto,
				handoffs: (pin = true) => handoffs(true, pin),
				checkSession: sessionCheck(admission),
			};
			const pageAccess = {
				host: this.handoff?.host,
				book,
				recheck,
				veto,
				password: this.handoff?.host.authMode === "password",
				handoffs: () => handoffs(true),
			};
			if (request.method === "DELETE" && id && this.purges) {
				if (id === "sources" && parts[3] !== undefined && parts.length === 4)
					return await this.purges.segment(
						request,
						admission,
						pageAccess,
						parts[3],
					);
				if (parts.length === 3)
					return await this.purges.task(request, admission, pageAccess, id);
			}
			if (parts.length > 3) {
				const kind = parts[3];
				if (kind === "webhooks")
					return await taskWebhooks(request, admission, pageAccess, parts);
				if (id && kind === "standing") {
					if (!this.handoff || !supportsStanding(book)) throw missing();
					return await this.#standing.handle(
						request,
						admission,
						pageAccess,
						this.handoff.host.origin,
						id,
						parts.slice(4),
					);
				}
				if (
					id &&
					(kind === "todos" ||
						kind === "completed-todos" ||
						(kind === "campaigns" && parts[5] === "todos"))
				) {
					if (!this.handoff) throw missing();
					return await this.#todos.handle(
						request,
						admission,
						pageAccess,
						this.handoff.host.origin,
						id,
						kind === "completed-todos"
							? { completed: true }
							: { conversationId: kind === "todos" ? null : (parts[4] ?? "") },
						parts.slice(kind === "campaigns" ? 6 : 4),
					);
				}
				if (id && kind === "campaign-history" && supportsHistory(book)) {
					const cid = parts[4],
						action = parts[5];
					const params = new URL(request.url).searchParams;
					if (request.method === "GET" && parts.length <= 5)
						return await this.#history.read(
							params,
							admission,
							pageAccess,
							id,
							cid,
						);
					if (
						request.method !== "POST" ||
						!cid ||
						parts.length !== 6 ||
						params.size ||
						(action !== "followup" && action !== "again")
					)
						throw missing();
					const drafts = handoffs(true);
					const taskId = id;
					function checkCampaign(): Promise<void>;
					function checkCampaign<T>(read: () => Promise<T>): Promise<T>;
					function checkCampaign<T>(read?: () => Promise<T>) {
						return drafts.checkTask(taskId, pageAccess, read);
					}
					return await this.conversations.handle(
						request,
						id,
						[cid, "send"],
						{ ...conversation, recheck: checkCampaign },
						action,
					);
				}
				if (id && (kind === "campaigns" || kind === "closings")) {
					if (request.method !== "GET" || parts.length > 5) throw missing();
					return await this.#campaigns.read(
						new URL(request.url).searchParams,
						admission,
						pageAccess,
						id,
						kind,
						parts[4],
					);
				}
				if (
					id &&
					parts[3] === "start" &&
					parts.length === 4 &&
					request.method === "POST"
				)
					return await handoffs().start(id, { recheck, veto });
				if (!id || parts[3] !== "sessions") throw missing();
				return await this.conversations.handle(
					request,
					id,
					parts.slice(4),
					conversation,
				);
			}
			// A write receipt also contains private history. The gate can close during commit.
			const deliver = async (task: LedgerTask) => {
				const drafts = task.work && handoffs();
				if (!drafts) {
					await recheck();
					return json(detail(task));
				}
				return json(detail(task, await drafts.readTask(task, pageAccess)));
			};
			if (request.method === "GET") {
				if (id === "status")
					return await taskStatus(book, this.directory, { recheck, veto }, () =>
						handoffs(false, false),
					);
				if (id !== undefined) {
					const task = await book.get(id);
					if (!task) throw missing();
					return await deliver(task);
				}
				const params = new URL(request.url).searchParams;
				const paged = params.has("limit") || params.has("cursor");
				const finish = standingList.bind(
					undefined,
					request,
					admission,
					paged ? pageAccess : { ...pageAccess, handoffs },
					this.handoff?.host.origin,
					summary,
				);
				let tasks: TaskSummaryView[];
				let paging: Pick<TasksView, "more" | "cursor"> | undefined;
				if (paged) {
					({ tasks, paging } = await this.#pages.read(
						params,
						admission,
						pageAccess,
						finish,
					));
				} else {
					const rows = await book.list({
						query: params.get("query") ?? "",
						previews: params.get("previews") === "1",
					});
					let work: Map<string, TaskWorkView> | undefined;
					if (rows.some((task) => task.work))
						work = await handoffs().views(rows, pageAccess);
					else await recheck();
					({ tasks } = await finish(rows, work));
				}
				if (veto()) throw missing();
				const directory = this.directory
					.agents()
					.filter((agent) => agent.status === "active" && !isHelper(agent))
					.map((agent) => ({
						name: agent.name,
						displayName: agent.displayName,
						character: characterOf(agent),
					}));
				const rules = directory.filter(
					({ name }) => !this.directory.isFixedEntry?.(name),
				);
				return json({
					...paging,
					...(this.handoff &&
						supportsHistory(book) && { campaigns: true as const }),
					...(this.handoff &&
						supportsStanding(book) && { standing: true as const }),
					...(this.handoff && supportsTodos(book) && { todos: true as const }),
					...(this.purges?.supports(book) && { purge: true as const }),
					tasks,
					rules,
					...(rules.length !== directory.length && { directory }),
				} satisfies TasksView);
			}
			if (request.method !== "POST")
				throw new HttpError(405, "Method not allowed.");
			const body = await bodyOf(request);
			// Reading the body may take time. Never switch books under an admitted write.
			await recheck();
			if (id === undefined) {
				const { work, requestId, ...fields } = creation(body);
				const create = createOnce(book, owner.principalId, requestId);
				if (!work) return await deliver(await create(fields));
				const drafts = handoffs();
				const { work: saved, witness } = await recheck(() =>
					drafts.draft(work),
				);
				if (witness) await drafts.confirm(witness);
				if (veto() || witness?.veto()) throw missing();
				const login = sessionCheck(admission);
				return await deliver(
					await create(
						{ ...fields, work: saved },
						witness
							? async (tx) =>
									(await login(tx)) && (await witness.lock(tx)) && !veto()
							: undefined,
					),
				);
			}
			const { version, change } = taskUpdate(body);
			const current = await book.get(id);
			if (!current) throw missing();
			if (!current.work) await recheck();
			const guard =
				current.work && (await handoffs().changeGuard(current, pageAccess));
			return await deliver(await book.change({ id, version }, change, guard));
		} catch (error) {
			if (!(error instanceof TaskLedgerError)) throw error;
			throw refusal(error);
		} finally {
			close();
		}
	}
}
