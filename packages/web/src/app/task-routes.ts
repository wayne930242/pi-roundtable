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
	TaskUpdateInput,
} from "../api-types.ts";
import type { Authenticated, Authenticator } from "../auth/authenticator.ts";
import type { Gate } from "../gate.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";
import { bodyOf, HttpError, optionalText } from "./api-http.ts";
import type { TaskConversations } from "./task-conversations.ts";
import {
	conflict,
	invalid,
	missing,
	only,
	revision,
	sessionView,
} from "./task-http.ts";
import { taskStatus } from "./task-status.ts";

function creation(body: Record<string, unknown>): TaskCreateInput {
	only(body, "title", "description", "assignee");
	return {
		title: optionalText(body, "title") ?? "",
		description: optionalText(body, "description") ?? "",
		assignee:
			body.assignee === null ? null : (optionalText(body, "assignee") ?? null),
	};
}

function changeOf(input: unknown): TaskUpdateInput["change"] {
	if (typeof input !== "object" || input === null || Array.isArray(input))
		throw invalid();
	const { kind, title, description, agent, handoff, text } = input as Record<
		string,
		unknown
	>;
	switch (kind) {
		case "edit":
			only(input, "kind", "title", "description");
			if (typeof title !== "string" || typeof description !== "string")
				throw invalid();
			return { kind, title, description };
		case "assign":
			only(input, "kind", "agent", "handoff");
			if (agent !== null && typeof agent !== "string") throw invalid();
			if (handoff !== undefined && typeof handoff !== "string") throw invalid();
			return { kind, agent, handoff: handoff ?? "" };
		case "progress":
			only(input, "kind", "text");
			if (typeof text !== "string") throw invalid();
			return { kind, text };
		case "complete":
		case "archive":
		case "reopen":
			only(input, "kind");
			return { kind };
		default:
			throw invalid();
	}
}

function update(body: Record<string, unknown>): TaskUpdateInput {
	only(body, "version", "change");
	return { version: revision(body.version), change: changeOf(body.change) };
}

function summary(task: TaskSummary): TaskSummaryView {
	return {
		id: task.id,
		version: task.version,
		title: task.title,
		description: task.description,
		status: task.status,
		assignee: task.assignee,
		assignmentVersion: task.assignmentVersion,
		handoff: task.handoff,
		progress: task.progress,
		createdAt: task.createdAt.toISOString(),
		updatedAt: task.updatedAt.toISOString(),
		sessions: task.sessions.map(sessionView),
	};
}

function detail(task: LedgerTask): TaskDetailView {
	return {
		...summary(task),
		history: task.history.map(({ version, at, agent, change }) => ({
			version,
			at: at.toISOString(),
			agent,
			change,
		})),
	};
}

/** Metadata never starts a turn. Only the session routes have a task execution port. */
export class TaskApi {
	constructor(
		private readonly ledger: TaskLedger,
		private readonly directory: Pick<AgentDirectory, "agents">,
		private readonly auth: Pick<Authenticator, "recheck">,
		private readonly gate: Pick<Gate, "required" | "onChanged">,
		private readonly conversations: TaskConversations,
	) {}

	#watch(
		{ actor, session, expiresAt, watchSession }: Authenticated,
		principalId: string,
		speakerId: string | undefined,
	) {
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
		const recheck = async (checkRevision?: () => Promise<void>) => {
			let visitor = await identify();
			do {
				changed = false;
				if ((await this.gate.required(viewerOf(visitor))).length)
					throw missing();
				// The link provider can wait on another service. Check the original login
				// and revision afterwards, repeating only reads if the gate changed again.
				visitor = await identify();
				if (checkRevision) await checkRevision();
				if (expired()) throw missing();
			} while (changed);
		};
		return {
			recheck,
			veto: () => changed || expired(),
			close: () => {
				off();
				login?.close();
			},
		};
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
		const { recheck, veto, close } = this.#watch(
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
			if (parts.length > 3) {
				if (!id || parts[3] !== "sessions") throw missing();
				return await this.conversations.handle(request, id, parts.slice(4), {
					owner,
					book,
					recheck,
					veto,
				});
			}
			// A write receipt also contains private history. The gate can close during commit.
			const deliver = async (view: TaskDetailView | TasksView) => {
				await recheck();
				return json(view);
			};
			if (request.method === "GET") {
				if (id === "status")
					return await taskStatus(book, this.directory, recheck);
				if (id !== undefined) {
					const task = await book.get(id);
					if (!task) throw missing();
					return await deliver(detail(task));
				}
				const params = new URL(request.url).searchParams;
				const tasks = await book.list({
					query: params.get("query") ?? "",
					previews: params.get("previews") === "1",
				});
				return await deliver({
					tasks: tasks.map(summary),
					rules: this.directory
						.agents()
						.filter((agent) => agent.status === "active" && !isHelper(agent))
						.map((agent) => ({
							name: agent.name,
							displayName: agent.displayName,
							character: characterOf(agent),
						})),
				} satisfies TasksView);
			}
			if (request.method !== "POST")
				throw new HttpError(405, "Method not allowed.");
			const body = await bodyOf(request);
			// Reading the body may take time. Never switch books under an admitted write.
			await recheck();
			if (id === undefined)
				return await deliver(detail(await book.create(creation(body))));
			const { version, change } = update(body);
			return await deliver(detail(await book.change({ id, version }, change)));
		} catch (error) {
			if (!(error instanceof TaskLedgerError)) throw error;
			switch (error.code) {
				case "denied":
				case "not-found":
					throw missing();
				case "invalid":
					throw invalid();
				case "conflict":
					throw conflict();
				case "transition":
					throw new HttpError(
						409,
						"The current task status does not allow this change.",
					);
			}
		} finally {
			close();
		}
	}
}
