import { type Static, type TObject, Type } from "typebox";
import {
	allowsTaskTools,
	BOOK_TOOL_GROUP,
	ENTRY_TOOL_GROUP,
	type TaskToolGroup,
} from "../../agents/task-tool-scope.ts";
import { campaignRevision } from "../../domain/campaign-tools.ts";
import type { ChannelKey, SessionTool } from "../../domain/sessions.ts";
import { TASK_TOOL_GROUP } from "../../domain/task-channel.ts";
import type { LedgerToolName } from "../../domain/task-tool-names.ts";
import { coordinatorSupport, todoSupport } from "../../domain/todo-runtime.ts";
import { timeZone } from "../../kernel/time.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { AgentServer } from "../../plugin-api/services.ts";
import { ToolRefusal, toolTurn } from "../../plugin-api/tool-turn.ts";
import { toolError, toolText } from "../../shared/tool-result.ts";
import { bindCampaignTool } from "./campaign-access.ts";
import { type CampaignView, campaignContext } from "./campaign-context.ts";
import type { coordinatorTodoTool } from "./coordinator-todo.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TaskLedger } from "./ledger-port.ts";
import {
	current,
	type entryCreator,
	groupOf,
	liveReader,
	unavailable,
} from "./session-access.ts";
import {
	reviewInput,
	type standingReviewTool,
} from "./standing-review-tool.ts";
import {
	itemDescription,
	itemInput,
	todo,
	todoDescription,
	todoInput,
} from "./todo-tool.ts";
import { campaignTurn } from "./turn-requests.ts";

const refusals: Record<TaskLedgerError["code"], string> = {
	denied: unavailable,
	"not-found": unavailable,
	conflict: "The task changed. Read it again and use the current version.",
	invalid: "Check the task fields and the agent name, if any.",
	transition: "The task's current status does not allow that change.",
};

const version = Type.Integer({ minimum: 1 });
const id = Type.String({ minLength: 1 });
const target = { id, version };
const closed = { additionalProperties: false };

const campaignInput = Type.Object(
	{
		action: Type.String({
			enum: ["current", "report", "proposeStanding", "finish", "search", "get"],
		}),
		version: Type.Optional(version),
		text: Type.Optional(Type.String()),
		reason: Type.Optional(id),
		suggestedSchedule: Type.Optional(id),
		futureWork: Type.Optional(id),
		result: Type.Optional(id),
		evidence: Type.Optional(id),
		unfinished: Type.Optional(Type.Array(id)),
		query: Type.Optional(Type.String()),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		cursor: Type.Optional(id),
		conversationId: Type.Optional(id),
	},
	closed,
);

// Pi providers need one object schema. Reject fields for another action too:
// a closing locator for get must never look like a target for finish.
async function rt(
	book: TaskLedgerView,
	input: Static<typeof campaignInput>,
	turn: ToolTurn,
) {
	const id = taskId(turn);
	function only(...fields: string[]) {
		if (
			Object.keys(input).some(
				(key) => key !== "action" && !fields.includes(key),
			)
		)
			throw new ToolRefusal("Use only the fields for this rt action.");
	}
	switch (input.action) {
		case "current":
			only();
			return current(await book.get(id));
		case "report": {
			only("version", "text");
			const { version, text } = input;
			if (version === undefined || text === undefined)
				throw new ToolRefusal(
					"Report with the version from current and progress text.",
				);
			return current(
				await book.change({ id, version }, { kind: "progress", text }),
			);
		}
		case "proposeStanding": {
			only("reason", "suggestedSchedule", "futureWork");
			const { reason, suggestedSchedule, futureWork } = input;
			if (!book.proposeStanding) throw new ToolRefusal(unavailable);
			if (!reason || !suggestedSchedule || !futureWork)
				throw new ToolRefusal(
					"Propose standing work with reason, suggestedSchedule and futureWork.",
				);
			return JSON.stringify(
				await book.proposeStanding({ reason, suggestedSchedule, futureWork }),
			);
		}
		case "finish": {
			only("result", "evidence", "unfinished");
			const { result, evidence, unfinished } = input;
			if (!book.closeCampaign) throw new ToolRefusal(unavailable);
			if (!result || !evidence || !unfinished)
				throw new ToolRefusal(
					"Finish requires result, evidence and unfinished (an empty array if none).",
				);
			return JSON.stringify(
				await book.closeCampaign({ result, evidence, unfinished }),
			);
		}
		case "search": {
			only("query", "limit", "cursor");
			const { query, limit = 10, cursor } = input;
			if (!book.listClosingsPage) throw new ToolRefusal(unavailable);
			return JSON.stringify(
				await book.listClosingsPage({ taskId: id, query, limit, cursor }),
			);
		}
		case "get": {
			only("conversationId");
			if (!input.conversationId)
				throw new ToolRefusal("Use a conversationId from search.");
			const record = await book.closing?.(id, input.conversationId);
			if (!record) throw new ToolRefusal(unavailable);
			return JSON.stringify(record);
		}
		default:
			throw new ToolRefusal("Unknown rt action.");
	}
}

function taskCreated(brief: string, live: () => boolean) {
	try {
		if (live()) return toolText(brief);
	} catch {
		// The session may be gone, but both creation paths have already committed.
	}
	return toolText("Task created. Do not retry.");
}

export function ledgerTools(
	ledger: TaskLedger,
	server: AgentServer,
	forCampaignTurn?: (turn: ToolTurn) => CampaignView,
	itemChannel?: () => ChannelKey | undefined,
	review?: ReturnType<typeof standingReviewTool>,
	coordinator?: ReturnType<typeof coordinatorTodoTool>,
	createAtEntry?: ReturnType<typeof entryCreator>,
) {
	const toolTiers: Record<string, "owner"> = {};
	function tool<S extends TObject>(
		primary: TaskToolGroup,
		name: LedgerToolName,
		description: string,
		parameters: S,
		invoke: (
			book: TaskLedgerView,
			input: Static<S>,
			turn: ToolTurn,
			live: () => boolean,
		) => Promise<string>,
	): SessionTool {
		toolTiers[name] = "owner";
		const campaign = name === "rt" || name === "todo";
		const recheckReader =
			name === "task_todo" || name === "task_search" || name === "task_get";
		const groups: TaskToolGroup[] =
			name === "task_create" && createAtEntry
				? [primary, ENTRY_TOOL_GROUP]
				: [primary];
		const contribution: SessionTool = {
			name: `tool:${name}`,
			phase: "tools",
			// Conditional tools must not be required by preflight's ordinary sessions.
			snapshot: () => {
				const grant = campaignTurn.getStore();
				const item = name === "todo" ? itemChannel?.() : undefined;
				const enabled =
					!campaign || (grant?.ledger === ledger && !grant.signal.aborted);
				return {
					revision: item
						? campaignRevision.item
						: enabled
							? campaignRevision.active
							: campaignRevision.idle,
					groups:
						!item && enabled
							? groups.map((group) => ({ name: group, tools: [name] }))
							: [],
					factory(session) {
						const group = item ? primary : groupOf(session, server);
						if (!group || !groups.includes(group)) return null;
						function inScope() {
							if (item)
								return (
									itemChannel?.() === item &&
									session.kind === "agent" &&
									session.homeChannel === item &&
									session.turnChannel === item &&
									session.agent?.session === item &&
									session.agent.home === item &&
									!session.agent.task &&
									!session.agent.group
								);
							if (!enabled || groupOf(session, server) !== group) return false;
							if (!campaign) return true;
							const live = campaignTurn.getStore();
							return (
								live?.ledger === ledger &&
								!live.signal.aborted &&
								live.conversationId === session.agent?.task?.conversationId
							);
						}
						if (!inScope()) return null;
						return (pi) => {
							if (name === "rt" && forCampaignTurn)
								campaignContext(pi, session, forCampaignTurn, inScope);
							pi.registerTool({
								name,
								label: name,
								description: item ? itemDescription : description,
								parameters: item ? itemInput : parameters,
								...((campaign || name === "task_todo") && {
									executionMode: "sequential" as const,
								}),
								async execute(callId, input, signal) {
									const turn = toolTurn(session, signal, callId);
									// Capture the reader before any await. Even refused calls have private arguments.
									const details = { privateTo: turn.speaker?.principalId };
									try {
										if (
											!inScope() ||
											(item && turn.provenance !== "handoff") ||
											!allowsTaskTools(
												group,
												turn.speaker,
												session.byMessage?.(),
												turn.provenance,
											)
										)
											throw new ToolRefusal(unavailable);
										// Pi validates these arguments against the same schema it registered.
										const book =
											campaign && !item
												? forCampaignTurn?.(turn)
												: ledger.forTurn(turn);
										if (!book) throw new ToolRefusal(unavailable);
										const live = liveReader(session, turn, group, inScope);
										const args = input as Static<S>;
										const text = await invoke(book, args, turn, live);
										if (name === "task_create")
											return { ...taskCreated(text, live), details };
										if (recheckReader && !live())
											throw new ToolRefusal(unavailable);
										return { ...toolText(text), details };
									} catch (error) {
										if (error instanceof TaskLedgerError)
											return { ...toolError(refusals[error.code]), details };
										if (error instanceof ToolRefusal)
											return { ...toolError(error.message), details };
										return {
											...toolError(
												"The task ledger could not finish this call.",
											),
											details,
										};
									}
								},
							});
						};
					},
				};
			},
		};
		if (campaign) bindCampaignTool(ledger, contribution, name);
		return contribution;
	}

	const sessionTools = [
		tool(
			BOOK_TOOL_GROUP,
			"task_search",
			"Search the owner's tasks, including past titles, handoffs, progress, messages and file names. Omit status to include completed and archived work. Returns tasks and more (limit 1–100, default 10). When more is true, repeat query and status with the returned cursor. Omit cursor to refresh or change filters.",
			Type.Object(
				{
					query: Type.Optional(Type.String()),
					limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
					cursor: Type.Optional(id),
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
			async (book, { query, status, limit = 10, cursor }, _turn, live) => {
				if (!book.listPage || !live()) throw new ToolRefusal(unavailable);
				return JSON.stringify(
					await book.listPage({ query, status, limit, cursor }),
				);
			},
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
			"When the owner asks directly, create an unassigned task. Both fields can be blank. No work starts.",
			Type.Object(
				{
					title: Type.Optional(Type.String()),
					description: Type.Optional(Type.String()),
				},
				closed,
			),
			async (book, { title, description }, turn, live) =>
				createAtEntry &&
				turn.agent &&
				server.directory.isFixedEntry?.(turn.agent.name)
					? createAtEntry(turn, { title, description }, live)
					: current(
							await book.create({ title, description }, async () => live()),
						),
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
			"Only when the owner chooses: assign or reassign to a permanent agent that is not a fixed entry, or pass null to unassign. Replaces the handoff summary, clears current progress and revokes old sessions. No work starts.",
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
			async (book, _, turn) => current(await book.get(taskId(turn))),
		),
		tool(
			TASK_TOOL_GROUP,
			"task_report",
			"Record progress only on this assignment. Use the version from task_current.",
			Type.Object({ version, text: Type.String() }, closed),
			async (book, { version, text }, turn) =>
				current(
					await book.change(
						{ id: taskId(turn), version },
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
	if (review)
		sessionTools.push(
			tool(
				BOOK_TOOL_GROUP,
				"task_standing_review",
				`List standing requests with action=list (optional taskId, limit 1–100, cursor; repeat filters). For an unreviewed pending request, check all pages of similar work with task_search (repeat its filters with cursor until more is false) and read the current task with task_get. Use action=review once with request id and version, taskId and taskVersion, duplicateCheck describing what you found, and document proposing long-term duties. Suggest an active permanent agent other than a fixed entry by name in assignee and one or more structured schedules in the host time zone ${timeZone()} (HH:mm, dates YYYY-MM-DD). Omit unknown suggestions for manual entry. Never invent a match. Only the owner can edit and confirm the proposal; this does not merge, assign, schedule or start work.`,
				reviewInput,
				(_book, input, turn, live) => review(turn, input, live),
			),
		);
	if (forCampaignTurn)
		sessionTools.push(
			tool(
				TASK_TOOL_GROUP,
				"rt",
				"This campaign only: current reads the pinned brief and progress; report writes progress with version from current and text. Use proposeStanding with reason, suggestedSchedule and futureWork to request a standing task, never to authorize or schedule it. While pending, keep working but do not finish with open todos. Explicitly finish once with result, evidence and unfinished (string array, [] if none); this does not complete the task. Search same-task closings including predecessors with search (optional literal query, limit 1–100, default 10; repeat query with cursor, omit cursor to refresh). Use get with a conversationId from search for one closing, never a transcript.",
				campaignInput,
				rt,
			),
		);
	if (forCampaignTurn && todoSupport.hosts.has(server.runtime)) {
		const contribution = tool(
			TASK_TOOL_GROUP,
			"todo",
			todoDescription,
			todoInput,
			todo,
		);
		todoSupport.tools.add(contribution);
		sessionTools.push(contribution);
	}
	if (coordinator && coordinatorSupport.hosts.has(server.runtime)) {
		const contribution = tool(
			BOOK_TOOL_GROUP,
			"task_todo",
			coordinator.description,
			coordinator.parameters,
			(_book, input, turn, live) => coordinator.invoke(turn, input, live),
		);
		coordinatorSupport.tools.add(contribution);
		sessionTools.push(contribution);
	}
	return { sessionTools, toolTiers };
}

function taskId(turn: ToolTurn) {
	const task = turn.agent?.task;
	if (!task) throw new ToolRefusal(unavailable);
	return task.taskId;
}
