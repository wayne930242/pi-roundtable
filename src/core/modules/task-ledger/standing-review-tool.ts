import type { SQL, TransactionSQL } from "bun";
import { type Static, Type } from "typebox";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import {
	type Book,
	bindActor,
	coordinatorIdentity,
	type LedgerHost,
} from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError } from "./ledger.ts";
import { PageCursors } from "./list-pages.ts";
import { inbox, type StandingPosition } from "./standing-records.ts";
import { recordReview } from "./standing-requests.ts";
import { standingTimings } from "./standing-transfer.ts";

const field = Type.String({ minLength: 1 });
const version = Type.Integer({ minimum: 1 });
const weekday = Type.Enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]);
const time = Type.String({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" });
const date = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const closed = { additionalProperties: false };
export const schedule = Type.Union([
	Type.Object(
		{ kind: Type.Literal("monthly-last-weekday"), weekday, time },
		closed,
	),
	Type.Object(
		{ kind: Type.Literal("once"), date, time, instant: Type.Optional(field) },
		closed,
	),
	Type.Object(
		{
			kind: Type.Literal("weekly"),
			weekdays: Type.Array(weekday, {
				minItems: 1,
				maxItems: 7,
				uniqueItems: true,
			}),
			time,
		},
		closed,
	),
	Type.Object(
		{
			kind: Type.Literal("every"),
			everyDays: Type.Integer({ minimum: 1, maximum: 365 }),
			startDate: date,
			time,
		},
		closed,
	),
]);
export const reviewInput = Type.Object(
	{
		action: Type.String({ enum: ["list", "review"] }),
		taskId: Type.Optional(field),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		cursor: Type.Optional(field),
		id: Type.Optional(field),
		version: Type.Optional(version),
		taskVersion: Type.Optional(version),
		duplicateCheck: Type.Optional(field),
		document: Type.Optional(field),
		assignee: Type.Optional(field),
		schedules: Type.Optional(Type.Array(schedule, { minItems: 1 })),
	},
	{ additionalProperties: false },
);

type Input = Static<typeof reviewInput>;
function required(value?: string) {
	if (!value || !text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

export function draftText(value?: string) {
	const content = required(value);
	if (Buffer.byteLength(content) > 1024 * 1024)
		throw new TaskLedgerError("invalid");
	return content;
}

function request(input: Input) {
	const { action, taskId, version, taskVersion } = input;
	const fields =
		action === "list"
			? ["limit", "cursor"]
			: [
					"id",
					"version",
					"taskVersion",
					"duplicateCheck",
					"document",
					"assignee",
					"schedules",
				];
	if (
		Object.keys(input).some(
			(key) => key !== "action" && key !== "taskId" && !fields.includes(key),
		)
	)
		throw new TaskLedgerError("invalid");
	if (action === "list")
		return {
			kind: "list" as const,
			taskId: taskId === undefined ? undefined : required(taskId),
			limit: input.limit ?? 10,
			cursor: input.cursor === undefined ? undefined : required(input.cursor),
		};
	if (
		action !== "review" ||
		!version ||
		!taskVersion ||
		!Number.isSafeInteger(version) ||
		!Number.isSafeInteger(taskVersion) ||
		version < 1 ||
		taskVersion < 1
	)
		throw new TaskLedgerError("invalid");
	return {
		kind: "review" as const,
		id: required(input.id),
		version,
		draft: {
			taskId: required(taskId),
			taskVersion,
			duplicateCheck: draftText(input.duplicateCheck),
			document: draftText(input.document),
			...(input.assignee !== undefined && {
				assignee: required(input.assignee),
			}),
			...(input.schedules !== undefined && {
				schedules: standingTimings(input.schedules),
			}),
		},
	};
}

async function lockReviewTask(
	tx: TransactionSQL,
	actor: Book,
	event: ReturnType<typeof request>,
) {
	if (event.kind === "list") return event;
	const [task]: { version: number; standing_request_id: string | null }[] =
		await tx`SELECT version,standing_request_id FROM ledger_tasks
		WHERE team_id=${actor.team} AND owner_id=${actor.owner} AND id=${event.draft.taskId}
		AND status='open' FOR UPDATE`;
	if (!task) throw new TaskLedgerError("denied");
	if (task.standing_request_id) throw new TaskLedgerError("conflict");
	return { ...event, lockedTaskVersion: task.version };
}

/** Private to the registered task-book tool. A public forTurn view has neither
 * direct-message provenance nor a way to recheck a reused session. */
export function standingReviewTool(sql: SQL, host: LedgerHost) {
	const pages = new PageCursors<StandingPosition>();
	return async (turn: ToolTurn, input: Input, live: () => boolean) => {
		const parsed = request(input);
		const { speaker: reader } = turn;
		if (!host.campaigns || !reader?.id || turn.provenance || !live())
			throw new TaskLedgerError("denied");
		const speaker = reader.id;
		const identity = coordinatorIdentity(turn.channel, reader);
		const verify = await bindActor(host, reader, turn)();
		return sql.begin(async (tx) => {
			const actor = await verify(tx);
			if (!actor.manager || actor.agent === null)
				throw new TaskLedgerError("denied");
			const event = await lockReviewTask(tx, actor, parsed);
			if (!(await lockOwner(tx, actor.owner, identity)) || !live())
				throw new TaskLedgerError("denied");
			const result =
				event.kind === "review"
					? await recordReview(tx, actor, { ...event, host })
					: await inbox(
							tx,
							actor,
							event.taskId,
							"",
							event.limit,
							pages.open(
								actor,
								speaker,
								identity,
								{ taskId: event.taskId },
								event.limit,
								event.cursor,
							),
						);
			if (!live()) throw new TaskLedgerError("denied");
			return JSON.stringify(result);
		});
	};
}
