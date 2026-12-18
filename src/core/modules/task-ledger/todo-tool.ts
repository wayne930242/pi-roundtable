import { type Static, Type } from "typebox";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { ToolRefusal } from "../../plugin-api/tool-turn.ts";
import type { TaskLedgerView } from "./ledger.ts";
import type { Todo } from "./todo-records.ts";

const string = Type.String({ minLength: 1 });
const version = Type.Integer({ minimum: 1 });
const actions = ["get", "report", "complete", "comment", "discussion"];
const fields = {
	id: Type.Optional(string),
	version: Type.Optional(version),
	assignmentVersion: Type.Optional(version),
	status: Type.Optional(
		Type.String({ enum: ["working", "blocked", "waiting"] }),
	),
	text: Type.Optional(string),
	who: Type.Optional(string),
	what: Type.Optional(string),
	result: Type.Optional(string),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	cursor: Type.Optional(string),
};
const closed = { additionalProperties: false };
export const itemInput = Type.Object(
	{
		...fields,
		action: Type.String({ enum: actions }),
		id: string,
	},
	closed,
);
export const todoInput = Type.Object(
	{
		...fields,
		action: Type.String({ enum: [...actions, "create", "list"] }),
		title: Type.Optional(string),
	},
	closed,
);

export const todoPageSize = 10;
export const itemDescription = `Only your assigned work. Use id to get the current item or page its discussion (limit 1–100, default ${todoPageSize}; pass cursor for more). Comment with id, assignmentVersion and text. Report with id, version and status: working or blocked needs text; waiting needs who and what. Complete with id, version and a nonblank result. Retry completion with the same version and result. Completion is not approval or campaign closure.`;
export const todoDescription = `Create a todo for yourself with title. List your unfinished todos in this campaign (limit and cursor as for discussion). ${itemDescription}`;

function required<T>(value: T | undefined, field: string): T {
	if (value === undefined)
		throw new ToolRefusal(`Provide ${field} for this todo action.`);
	return value;
}

function receipt(value: unknown) {
	if (value === undefined)
		throw new ToolRefusal("The todo ledger is unavailable.");
	return JSON.stringify(value);
}

/** Both Pi schemas are flat objects. Require the exact fields for the requested
 * operation as well, so a target or status cannot be silently discarded. */
export async function todo(
	book: TaskLedgerView,
	input: Static<typeof todoInput>,
	turn: ToolTurn,
) {
	function only(...keys: (keyof typeof input)[]) {
		const allowed = new Set<string>(["action", ...keys]);
		if (Object.keys(input).some((key) => !allowed.has(key)))
			throw new ToolRefusal("Use only the fields for this todo action.");
	}
	const { action, limit = todoPageSize, cursor } = input;
	const agent = turn.agent;
	if (action === "create" || action === "list") {
		if (!agent?.task)
			throw new ToolRefusal("No campaign board is available here.");
		const { conversationId } = agent.task;
		if (action === "create") {
			only("title");
			return receipt(
				await book.createTodo?.({
					conversationId,
					assignee: agent.name,
					title: required(input.title, "title"),
				}),
			);
		}
		only("limit", "cursor");
		return receipt(
			await book.listTodosPage?.({ conversationId, limit, cursor }),
		);
	}
	const id = required(input.id, "id");
	switch (action) {
		case "get":
			only("id");
			return receipt(await book.todo?.(id));
		case "discussion":
			only("id", "limit", "cursor");
			return receipt(await book.todoDiscussionPage?.({ id, limit, cursor }));
		case "comment": {
			only("id", "assignmentVersion", "text");
			const assignmentVersion = required(
				input.assignmentVersion,
				"assignmentVersion",
			);
			return receipt(
				await book.commentTodo?.(
					{ id, assignmentVersion },
					required(input.text, "text"),
				),
			);
		}
		case "report": {
			const version = required(input.version, "version");
			const { status } = input;
			let progress: Todo["progress"];
			if (status === "waiting") {
				only("id", "version", "status", "who", "what");
				progress = {
					status,
					who: required(input.who, "who"),
					what: required(input.what, "what"),
				};
			} else if (status === "working" || status === "blocked") {
				only("id", "version", "status", "text");
				progress = { status, text: required(input.text, "text") };
			} else throw new ToolRefusal("Specify working, blocked or waiting.");
			return receipt(await book.reportTodo?.({ id, version }, progress));
		}
		case "complete": {
			only("id", "version", "result");
			const version = required(input.version, "version");
			return receipt(
				await book.completeTodo?.(
					{ id, version },
					required(input.result, "result"),
				),
			);
		}
		default:
			throw new ToolRefusal("Unknown todo action.");
	}
}
