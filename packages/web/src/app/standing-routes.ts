import {
	type StandingRecurrence,
	TaskLedgerError,
	type TaskLedgerView,
	type Weekday,
} from "pi-roundtable";
import type {
	StandingConfirmInput,
	StandingRequestInput,
	StandingRequestsView,
	StandingRequestView,
	StandingScheduleInput,
	StandingScheduleReceipt,
	StandingView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bodyOf, requiredText } from "./api-http.ts";
import { ownerTask } from "./owner-task.ts";
import { invalid, missing, only, revision, taskUuid } from "./task-http.ts";
import { type PageAccess, pageParameters, TaskCursors } from "./task-pages.ts";

type Standing = ReturnType<NonNullable<TaskLedgerView["ownerStanding"]>>;
type Row = Awaited<ReturnType<NonNullable<Standing["requestStanding"]>>>;

export function supportsStanding(book: TaskLedgerView) {
	return !!(book.ownerStanding && book.workScope && book.startNextCampaign);
}

function project(
	taskId: string,
	row?: Row,
	expected?: string,
): StandingRequestView {
	if (!row || row.taskId !== taskId || (expected && row.id !== expected))
		throw missing();
	const { id, createdAt, agent, conversationId, status, review } = row;
	return {
		taskId,
		id,
		createdAt: createdAt.toISOString(),
		...(review && {
			review: {
				agent: review.agent,
				taskVersion: review.taskVersion,
				duplicateCheck: review.duplicateCheck,
				document: review.document,
				...(review.assignee !== undefined && { assignee: review.assignee }),
				...(review.schedules && { schedules: review.schedules }),
			},
		}),
		...(agent === null
			? {
					agent,
					conversationId,
					reason: null,
					suggestedSchedule: null,
					futureWork: null,
				}
			: {
					agent,
					conversationId,
					reason: row.reason,
					suggestedSchedule: row.suggestedSchedule,
					futureWork: row.futureWork,
				}),
		...(status === "pending"
			? { status, version: row.version, decidedAt: null }
			: {
					status,
					version: row.version,
					decidedAt: row.decidedAt.toISOString(),
				}),
	};
}

function weekday(day: unknown): Weekday {
	switch (day) {
		case "mon":
		case "tue":
		case "wed":
		case "thu":
		case "fri":
		case "sat":
		case "sun":
			return day;
		default:
			throw invalid();
	}
}

/** Check the wire shape here. The ledger validates calendar dates and computes
 * first runs in the host zone only on the first successful confirmation. */
export function timing(input: unknown): StandingRecurrence {
	if (!input || typeof input !== "object" || Array.isArray(input))
		throw invalid();
	const fields = input as Record<string, unknown>;
	const { kind, weekdays } = fields;
	const time = requiredText(fields, "time");
	switch (kind) {
		case "monthly-last-weekday":
			only(fields, "kind", "time", "weekday");
			return { kind, time, weekday: weekday(fields.weekday) };
		case "once":
			only(fields, "kind", "time", "date", "instant");
			return {
				kind,
				time,
				date: requiredText(fields, "date"),
				...(fields.instant !== undefined && {
					instant: requiredText(fields, "instant"),
				}),
			};
		case "every":
			only(fields, "kind", "time", "startDate", "everyDays");
			return {
				kind,
				time,
				startDate: requiredText(fields, "startDate"),
				everyDays: revision(fields.everyDays),
			};
		case "weekly":
			only(fields, "kind", "time", "weekdays");
			if (!Array.isArray(weekdays)) throw invalid();
			return { kind, time, weekdays: weekdays.map(weekday) };
		default:
			throw invalid();
	}
}

function confirmation(body: Record<string, unknown>): StandingConfirmInput {
	only(
		body,
		"version",
		"taskVersion",
		"source",
		"document",
		"assignee",
		"schedules",
	);
	const { document, assignee } = body;
	if (
		typeof document !== "string" ||
		!document.trim() ||
		typeof assignee !== "string" ||
		!assignee.trim() ||
		!Array.isArray(body.schedules) ||
		!body.schedules.length
	)
		throw invalid();
	return {
		version: revision(body.version),
		taskVersion: revision(body.taskVersion),
		source: body.source === null ? null : taskUuid(body.source),
		document,
		assignee,
		schedules: body.schedules.map(timing),
	};
}

async function overview(book: Standing, taskId: string): Promise<StandingView> {
	const saved = await book.standingSettings?.(taskId);
	if (!saved || saved.taskId !== taskId) throw missing();
	const live = await book.standingSchedules?.(taskId);
	if (!live) throw missing();
	const { id, version, taskVersion, source, document, assignee, timeZone } =
		saved;
	let nextRun: string | null = null;
	const schedules = live.map(
		({ slot, paused, nextRun: due, campaignNumber }) => {
			// The confirmation is immutable. Removing a timing never renumbers later slots.
			const recurrence = saved.schedules[slot];
			if (!recurrence) throw missing();
			const at = due?.toISOString() ?? null;
			if (at && (!nextRun || at < nextRun)) nextRun = at;
			return {
				slot,
				paused,
				nextRun: at,
				recurrence,
				timeZone,
				...(recurrence.kind === "once" &&
					!at &&
					campaignNumber !== undefined &&
					Number.isSafeInteger(campaignNumber) &&
					campaignNumber > 0 && { campaignNumber }),
			};
		},
	);
	return {
		settings: {
			assignmentVersion: saved.assignmentVersion,
			id,
			version,
			taskId,
			taskVersion,
			source,
			document,
			assignee,
			timeZone,
			schedules: saved.schedules,
		},
		schedules,
		nextRun,
	};
}

/** All standing routes are scoped by the task URL, including exact request reads.
 * No proposal, decision or schedule control invokes the manual start path. */
export class StandingRoutes {
	readonly #cursors = new TaskCursors();

	async handle(
		request: Request,
		admission: Authenticated,
		access: PageAccess,
		origin: string,
		taskId: string,
		parts: readonly string[],
	) {
		const { guard, deliver, drafts } = ownerTask(
			request,
			admission,
			access,
			origin,
			taskId,
		);
		const scoped = (schedule?: StandingScheduleInput) => {
			const book = access.book.ownerStanding?.({
				...guard,
				...(schedule && { schedule }),
			});
			if (!book) throw missing();
			return book;
		};
		const [kind, key, action] = parts;
		const params = new URL(request.url).searchParams;
		if (request.method === "GET") {
			if (parts.length === 0 && !params.size)
				return deliver(() => overview(scoped(), taskId));
			if (kind !== "requests" || parts.length > 2) throw missing();
			if (key !== undefined) {
				if (params.size) throw invalid();
				const id = taskUuid(key);
				return deliver(async () =>
					project(taskId, await scoped().standingRequest?.(id), id),
				);
			}
			const { query, limit, cursor } = pageParameters(params);
			const filter = { taskId, query };
			const { after, expires, issue } = this.#cursors.open(
				admission,
				access.password,
				filter,
				cursor,
			);
			return deliver(async () => {
				const page = await scoped().listStandingRequestsPage?.({
					...filter,
					limit,
					...(after && { cursor: after }),
				});
				if (!page) throw missing();
				return {
					requests: page.requests.map((row) => project(taskId, row)),
					...(page.more
						? { more: true, cursor: issue(page.cursor) }
						: { more: false }),
				} satisfies StandingRequestsView;
			}, expires);
		}
		if (request.method !== "POST" || parts.length > 3) throw missing();
		if (params.size) throw invalid();
		if (kind === "start" && parts.length === 1)
			return drafts.start(
				taskId,
				{ recheck: access.recheck, veto: guard.veto },
				true,
			);
		const body = await bodyOf(request);
		if (
			kind === "schedules" &&
			key &&
			(action === "pause" || action === "remove")
		) {
			only(body, "id", "taskVersion");
			if (!/^(0|[1-9]\d*)$/.test(key)) throw invalid();
			const slot = Number(key);
			const schedule = {
				id: taskUuid(body.id),
				taskVersion: revision(body.taskVersion),
			};
			return deliver(async () => {
				const book = scoped(schedule);
				if (!book.changeStandingSchedule) throw missing();
				await book.changeStandingSchedule(taskId, slot, action);
				return { slot, action } satisfies StandingScheduleReceipt;
			});
		}
		if (kind !== "requests") throw missing();
		if (key === undefined) {
			only(body, "requestId", "conversationId");
			const input: StandingRequestInput = {
				requestId: taskUuid(body.requestId),
				...(body.conversationId !== undefined && {
					conversationId: taskUuid(body.conversationId),
				}),
			};
			return deliver(async () =>
				project(taskId, await scoped().requestStanding?.({ taskId, ...input })),
			);
		}
		const id = taskUuid(key);
		if (action === "confirm") {
			const input = confirmation(body);
			try {
				return await deliver(async () =>
					project(
						taskId,
						await scoped().confirmStanding?.({ id, taskId, ...input }),
						id,
					),
				);
			} catch (error) {
				// Only after deliver has rechecked owner access on the failed write.
				if (
					error instanceof TaskLedgerError &&
					error.code === "invalid" &&
					"reason" in error &&
					error.reason === "suggested-knight-replaced"
				)
					return json({ error: invalid().message, reason: error.reason }, 400);
				throw error;
			}
		}
		if (action !== "refuse" && action !== "cancel") throw missing();
		only(body, "version");
		const version = revision(body.version);
		return deliver(async () =>
			project(
				taskId,
				await scoped().dismissStanding?.({ id, version }, action),
				id,
			),
		);
	}
}
