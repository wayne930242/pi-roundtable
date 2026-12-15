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
import { bad, bodyOf, HttpError, optionalText } from "./api-http.ts";
import { taskStatus } from "./task-status.ts";

const missing = () => new HttpError(404, "There is no such API.");
const invalid = () => bad("Invalid task request.");

function only(body: object, ...fields: string[]) {
	if (Object.keys(body).some((key) => !fields.includes(key))) throw invalid();
}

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
	const { version } = body;
	if (
		typeof version !== "number" ||
		!Number.isSafeInteger(version) ||
		version < 1
	)
		throw invalid();
	return { version, change: changeOf(body.change) };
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
		sessions: task.sessions.map(
			({ conversationId, taskId, agent, createdAt, assignmentVersion }) => ({
				conversationId,
				taskId,
				agent,
				createdAt: createdAt.toISOString(),
				assignmentVersion,
			}),
		),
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

/** Only the owner's book and the definitions it can use. No room or turn port. */
export class TaskApi {
	constructor(
		private readonly ledger: TaskLedger,
		private readonly directory: Pick<AgentDirectory, "agents">,
		private readonly auth: Pick<Authenticator, "recheck">,
		private readonly gate: Pick<Gate, "required">,
	) {}

	async handle(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
		owner: Speaker,
	): Promise<Response> {
		const id = parts[2];
		if (parts.length > 3 || (id === "status" && request.method !== "GET"))
			throw missing();
		try {
			const book = this.ledger.forOwner(owner);
			if (request.method === "GET") {
				if (id === "status")
					return await taskStatus(
						book,
						this.directory,
						admission,
						this.auth,
						this.gate,
					);
				if (id !== undefined) {
					const task = await book.get(id);
					if (!task) throw missing();
					return json(detail(task));
				}
				const query = URL.parse(request.url)?.searchParams.get("query") ?? "";
				const tasks = await book.list({ query });
				return json({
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
			const { actor, session, expiresAt } = admission;
			const checked = await this.auth.recheck({ actor, session });
			if (
				"refusal" in checked ||
				checked.visitor.tier !== "owner" ||
				checked.visitor.principal.id !== owner.principalId ||
				(expiresAt && expiresAt.getTime() <= Date.now())
			)
				throw missing();
			if (id === undefined)
				return json(detail(await book.create(creation(body))));
			const { version, change } = update(body);
			return json(detail(await book.change({ id, version }, change)));
		} catch (error) {
			if (!(error instanceof TaskLedgerError)) throw error;
			switch (error.code) {
				case "denied":
				case "not-found":
					throw missing();
				case "invalid":
					throw invalid();
				case "conflict":
					throw new HttpError(
						409,
						"This task has changed. Reload it and try again.",
					);
				case "transition":
					throw new HttpError(
						409,
						"The current task status does not allow this change.",
					);
			}
		}
	}
}
