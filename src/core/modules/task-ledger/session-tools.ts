import { type Static, type TObject, Type } from "typebox";
import {
	allowsTaskTools,
	BOOK_TOOL_GROUP,
	type TaskToolGroup,
	taskToolGroup,
} from "../../agents/task-tool-scope.ts";
import type { SessionContext, SessionTool } from "../../domain/sessions.ts";
import { TASK_TOOL_GROUP } from "../../domain/task-channel.ts";
import { defineTool, ToolRefusal } from "../../plugin-api/define.ts";
import type { AgentServer } from "../../plugin-api/services.ts";
import {
	type LedgerTask,
	type TaskLedger,
	TaskLedgerError,
	type TaskLedgerView,
} from "./ledger.ts";

const unavailable = "This task is not available here.";
const refusals: Record<TaskLedgerError["code"], string> = {
	denied: unavailable,
	"not-found": unavailable,
	conflict: "The task changed. Read it again and use the current version.",
	invalid: "Check the task fields and the agent name, if any.",
	transition: "The task's current status does not allow that change.",
};

/** The worker gets the current brief, not session links or a revision log, even on writes. */
function current(task: LedgerTask | undefined) {
	if (!task) throw new ToolRefusal(unavailable);
	const {
		id,
		version,
		status,
		title,
		description,
		assignee,
		handoff,
		progress,
	} = task;
	return JSON.stringify({
		id,
		version,
		status,
		title,
		description,
		assignee,
		handoff,
		progress,
	});
}

const version = Type.Integer({ minimum: 1 });
const id = Type.String({ minLength: 1 });
const target = { id, version };
const closed = { additionalProperties: false };

export function ledgerTools(ledger: TaskLedger, server: AgentServer) {
	function groupOf(session: SessionContext) {
		if (
			session.kind !== "agent" ||
			session.homeChannel !== session.agent?.home ||
			session.turnChannel !== session.homeChannel
		)
			return undefined;
		return taskToolGroup(session.agent, server.directory, () =>
			server.team.coordinator(),
		);
	}

	const toolTiers: Record<string, "owner"> = {};
	function tool<S extends TObject>(
		group: TaskToolGroup,
		name: string,
		description: string,
		parameters: S,
		invoke: (
			book: TaskLedgerView,
			input: Static<S>,
			session: SessionContext,
		) => Promise<string>,
	): SessionTool {
		toolTiers[name] = "owner";
		return {
			name: `tool:${name}`,
			phase: "tools",
			// Conditional tools must not be required by preflight's ordinary sessions.
			snapshot: () => ({
				revision: 0,
				groups: [{ name: group, tools: [name] }],
				factory(session) {
					if (groupOf(session) !== group) return null;
					return defineTool({
						name,
						description,
						parameters,
						minTier: "owner",
						async run(input, turn) {
							// The session may outlive a turn or a change of coordinator.
							if (
								groupOf(session) !== group ||
								!allowsTaskTools(
									group,
									turn.speaker,
									session.byMessage?.(),
									turn.provenance,
								)
							)
								throw new ToolRefusal(unavailable);
							try {
								return await invoke(ledger.forTurn(turn), input, session);
							} catch (error) {
								if (!(error instanceof TaskLedgerError)) throw error;
								throw new ToolRefusal(refusals[error.code]);
							}
						},
					})
						.session.snapshot()
						.factory(session);
				},
			}),
		};
	}

	const sessionTools = [
		tool(
			BOOK_TOOL_GROUP,
			"task_search",
			"Search the owner's tasks, including past titles, handoffs and progress. Omit status to include completed and archived work.",
			Type.Object(
				{
					query: Type.Optional(Type.String()),
					status: Type.Optional(
						Type.Union([
							Type.Literal("open"),
							Type.Literal("completed"),
							Type.Literal("archived"),
						]),
					),
				},
				closed,
			),
			async (book, { query, status }) =>
				JSON.stringify(await book.list({ query, status })),
		),
		tool(
			BOOK_TOOL_GROUP,
			"task_get",
			"Read one task, including its version, revision history and conversation links.",
			Type.Object({ id }, closed),
			async (book, { id }) => {
				const task = await book.get(id);
				if (!task) throw new ToolRefusal(unavailable);
				return JSON.stringify(task);
			},
		),
		tool(
			BOOK_TOOL_GROUP,
			"task_create",
			"Create an unassigned task. Both fields can be blank. No work starts.",
			Type.Object(
				{
					title: Type.Optional(Type.String()),
					description: Type.Optional(Type.String()),
				},
				closed,
			),
			async (book, { title, description }) =>
				current(await book.create({ title, description })),
		),
		tool(
			BOOK_TOOL_GROUP,
			"task_edit",
			"Replace both title and description of an open task at the version you read.",
			Type.Object(
				{ ...target, title: Type.String(), description: Type.String() },
				closed,
			),
			async (book, { id, version, title, description }) =>
				current(
					await book.change(
						{ id, version },
						{ kind: "edit", title, description },
					),
				),
		),
		tool(
			BOOK_TOOL_GROUP,
			"task_assign",
			"Only when the owner chooses: assign or reassign to a permanent agent, or pass null to unassign. Replaces the handoff summary, clears current progress and revokes old sessions. No work starts.",
			Type.Object(
				{
					...target,
					agent: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
					handoff: Type.Optional(Type.String()),
				},
				closed,
			),
			async (book, { id, version, agent, handoff }) =>
				current(
					await book.change(
						{ id, version },
						{ kind: "assign", agent, handoff },
					),
				),
		),
		tool(
			BOOK_TOOL_GROUP,
			"task_progress",
			"Record progress on an open task at the version you read.",
			Type.Object({ ...target, text: Type.String() }, closed),
			async (book, { id, version, text }) =>
				current(await book.change({ id, version }, { kind: "progress", text })),
		),
		...(["complete", "archive", "reopen"] as const).map((kind) =>
			tool(
				BOOK_TOOL_GROUP,
				`task_${kind}`,
				`Apply ${kind} to one task at the version you read. This does not start work.`,
				Type.Object(target, closed),
				async (book, { id, version }) =>
					current(await book.change({ id, version }, { kind })),
			),
		),
		tool(
			TASK_TOOL_GROUP,
			"task_current",
			"Read this task's brief, handoff summary, progress and version.",
			Type.Object({}, closed),
			async (book, _, session) => current(await book.get(taskId(session))),
		),
		tool(
			TASK_TOOL_GROUP,
			"task_report",
			"Record progress only on this assignment. Use the version from task_current.",
			Type.Object({ version, text: Type.String() }, closed),
			async (book, { version, text }, session) =>
				current(
					await book.change(
						{ id: taskId(session), version },
						{ kind: "progress", text },
					),
				),
		),
		tool(
			TASK_TOOL_GROUP,
			"task_defer",
			"File a separate follow-up for later. Returns its ID; it stays unassigned and no work starts.",
			Type.Object(
				{
					title: Type.String({ minLength: 1 }),
					description: Type.Optional(Type.String()),
				},
				closed,
			),
			(book, { title, description }) => book.defer({ title, description }),
		),
	];
	return { sessionTools, toolTiers };
}

function taskId(session: SessionContext) {
	const task = session.agent?.task;
	if (!task) throw new ToolRefusal(unavailable);
	return task.taskId;
}
