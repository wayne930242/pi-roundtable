import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import { timeZone, zonedStamp } from "../../kernel/time.ts";
import {
	monthlyLastWeekday,
	nextStandingRun,
	parseRecurrence,
	type StandingRecurrence,
} from "../schedules/recurrence.ts";
import {
	type Actor,
	type Book,
	generation,
	type LedgerHost,
} from "./access.ts";
import { applyChange, text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TaskRow } from "./reads.ts";
import { armTimings } from "./standing-timing.ts";

export type Confirmation = Parameters<
	NonNullable<TaskLedgerView["confirmStanding"]>
>[0];
type Settings = NonNullable<
	Awaited<ReturnType<NonNullable<TaskLedgerView["standingSettings"]>>>
>;

function required(value: string) {
	if (!text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

/** Accept actual, unambiguous schedule settings, not natural language, relative
 * tool input, destinations, or instructions. Do not recompute time on replay. */
function timing(input: StandingRecurrence): StandingRecurrence {
	const now = new Date();
	let parsed: StandingRecurrence;
	switch (input?.kind) {
		case "monthly-last-weekday":
			parsed = monthlyLastWeekday(input.weekday, input.time);
			break;
		case "once": {
			const { date, time, instant } = input;
			parsed = parseRecurrence(
				{ at: `${required(date)} ${required(time)}` },
				now,
			);
			if (instant !== undefined && parsed.kind === "once") {
				const at = new Date(required(instant));
				if (at.toISOString() !== instant || at.getTime() % 60_000 !== 0)
					throw new TaskLedgerError("invalid");
				parsed.instant = instant;
			}
			break;
		}
		case "every":
			parsed = parseRecurrence(
				{
					time: input.time,
					every_days: input.everyDays,
					start_date: required(input.startDate),
				},
				now,
			);
			break;
		case "weekly": {
			const { weekdays, time } = input;
			if (!Array.isArray(weekdays) || weekdays.length > 7)
				throw new TaskLedgerError("invalid");
			const weekly = parseRecurrence({ time, weekdays }, now);
			if (
				weekly.kind !== "weekly" ||
				weekly.weekdays.length !== weekdays.length ||
				!weekdays.every((day) => weekly.weekdays.includes(day))
			)
				throw new TaskLedgerError("invalid");
			// Validate without sorting the owner's selection on a round trip.
			parsed = { ...weekly, weekdays: [...weekdays] };
			break;
		}
		default:
			throw new TaskLedgerError("invalid");
	}
	if (!isDeepStrictEqual(parsed, input)) throw new TaskLedgerError("invalid");
	return parsed;
}

export function standingTimings(schedules: readonly StandingRecurrence[]) {
	if (!Array.isArray(schedules) || !schedules.length)
		throw new TaskLedgerError("invalid");
	try {
		return Array.from(schedules, timing);
	} catch {
		throw new TaskLedgerError("invalid");
	}
}

export function confirmation(input: Confirmation): Confirmation {
	const id = required(input?.id);
	const {
		taskId,
		version,
		taskVersion,
		source,
		document,
		assignee,
		schedules,
	} = input;
	if (
		![version, taskVersion].every((n) => Number.isSafeInteger(n) && n > 0) ||
		Buffer.byteLength(required(document)) > 1024 * 1024
	)
		throw new TaskLedgerError("invalid");
	return {
		id,
		version,
		taskId: required(taskId),
		taskVersion,
		source: source === null ? null : required(source),
		document,
		assignee: required(assignee),
		schedules: standingTimings(schedules),
	};
}

export async function settings(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
) {
	if (actor.agent !== null) throw new TaskLedgerError("denied");
	const [row]: {
		settings: ReturnType<typeof snapshot>;
		assignmentVersion: number;
	}[] =
		await tx`SELECT d.settings,s.assignment_version AS "assignmentVersion" FROM ledger_tasks t
		JOIN ledger_standing_decisions d ON d.request_id=t.standing_request_id
		JOIN ledger_standing_schedules s ON s.request_id=d.request_id AND s.slot=0
		WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND t.id=${taskId}`;
	return row && { ...row.settings, assignmentVersion: row.assignmentVersion };
}

export async function checkReplay(tx: TransactionSQL, input: Confirmation) {
	const [same] =
		await tx`SELECT 1 FROM ledger_standing_decisions WHERE request_id=${input.id}
		AND settings - 'timeZone' = ${input}::jsonb`;
	if (!same) throw new TaskLedgerError("conflict");
}

/** A prepared link is not an outing. A closed temporary list with unfinished
 * work must never be resurrected by picking its conversation after the fact. */
async function openSource(
	tx: TransactionSQL,
	book: Book,
	task: TaskRow,
	source: string | null,
) {
	// The owner chooses among this task's actual outings. A reassignment
	// revokes the old session, not the owner's ability to carry its work.
	const candidates = tx`FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
		LEFT JOIN ledger_campaign_closings x USING (conversation_id)
		WHERE e.team_id=${book.team} AND e.owner_id=${book.owner} AND e.task_id=${task.id}`;
	if (source !== null) {
		const [selected] =
			await tx`SELECT x.closed_at ${candidates} AND e.conversation_id=${source}`;
		if (!selected) throw new TaskLedgerError("transition");
		if (!selected.closed_at) return source;
		const [unfinished] =
			await tx`SELECT 1 FROM ledger_todos WHERE conversation_id=${source} AND result IS NULL LIMIT 1`;
		if (unfinished) throw new TaskLedgerError("transition");
	}
	const [open] =
		await tx`SELECT 1 ${candidates} AND x.closed_at IS NULL LIMIT 1`;
	if (open) throw new TaskLedgerError("transition");
}

/** Validate against the current host zone on first submission, never on replay.
 * Only the owner confirmation uses the resulting dates to arm schedules. */
export function firstRuns(schedules: readonly StandingRecurrence[]) {
	const now = new Date();
	return schedules.map((schedule) => {
		const next = nextStandingRun(schedule, now);
		if (
			!next ||
			(schedule.kind === "once" &&
				schedule.instant &&
				zonedStamp(next) !== `${schedule.date} ${schedule.time}`)
		)
			throw new TaskLedgerError("invalid");
		return next;
	});
}

class ReplacedSuggestion extends TaskLedgerError {
	readonly reason = "suggested-knight-replaced";
	constructor() {
		super("invalid");
	}
}

/** applyStanding holds the task lock and has tentatively spent the request.
 * A failed transfer or final owner check rolls back that decision as well. */
export async function transfer(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	input: Confirmation,
) {
	const { id, taskId, taskVersion, assignee, document, schedules } = input;
	const [task]: (TaskRow & { suggested_generation: string | null })[] =
		await tx`SELECT t.*, v.assignee_generation AS suggested_generation FROM ledger_tasks t
		LEFT JOIN ledger_standing_reviews v ON v.request_id=${id} AND v.assignee=${assignee}
		WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND t.id=${taskId}`;
	if (!task || task.standing_request_id || task.version !== taskVersion)
		throw new TaskLedgerError("conflict");
	const source = await openSource(tx, actor, task, input.source);
	const birth = await generation(tx, host, actor.team, assignee);
	if (!birth) throw new TaskLedgerError("invalid");
	if (task.suggested_generation !== null && task.suggested_generation !== birth)
		throw new ReplacedSuggestion();
	if (task.assignee === assignee && task.assignee_generation !== birth)
		throw new TaskLedgerError("invalid");
	const runs = firstRuns(schedules);
	const reassigned =
		task.assignee === assignee
			? undefined
			: await applyChange(tx, host, actor, taskId, task.version, {
					kind: "assign",
					agent: assignee,
				});
	const updated = await applyChange(
		tx,
		host,
		actor,
		taskId,
		reassigned?.result.version ?? task.version,
		{ kind: "edit", title: task.title, description: document },
		undefined,
		id,
	);
	await armTimings(tx, id, updated.result, runs);
	if (source) {
		await tx`INSERT INTO ledger_standing_outings (conversation_id,request_id) VALUES (${source},${id})`;
		await tx`UPDATE ledger_todos SET standing_request_id=${id} WHERE conversation_id=${source} AND result IS NULL`;
	}
	return reassigned?.changed ?? false;
}

export function snapshot(
	input: Confirmation,
): Omit<Settings, "assignmentVersion"> {
	return { ...input, timeZone: timeZone() };
}
