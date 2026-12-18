import type {
	CampaignHistoryView,
	CampaignRow,
	StandingConfirmInput,
	StandingRequestInput,
	StandingRequestsView,
	StandingRequestView,
	StandingView,
	TaskSummaryView,
	TaskTodosView,
	TaskTodoView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { campaignPath, campaignSession } from "./campaign-history.ts";
import { translate as t } from "./messages.ts";
import { taskPath } from "./task-board-model.ts";
import type { TaskGrant } from "./task-board-reads.ts";

function check(ok: unknown): asserts ok {
	if (!ok)
		throw new ApiFailure(t("This task changed. Check it before trying again."));
}
const requests = (id: string) => `${taskPath(id)}/standing/requests`;
const exact = (row: StandingRequestView) =>
	`${requests(row.taskId)}/${encodeURIComponent(row.id)}`;

/** Never publish a partial choice set: an empty prefix is not permission to transfer nothing. */
async function pages<P extends { more: boolean; cursor?: string }>(
	grant: TaskGrant,
	path: string,
	signal: AbortSignal,
	accept: (page: P) => void,
) {
	const seen = new Set<string>();
	let cursor = "";
	for (;;) {
		const page = await grant.access<P>(
			`${path}?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			signal,
		);
		accept(page);
		if (page.more === false) return;
		check(page.more === true && page.cursor && !seen.has(page.cursor));
		cursor = page.cursor;
		seen.add(cursor);
	}
}
export async function inbox(grant: TaskGrant, id: string, signal: AbortSignal) {
	const pending: StandingRequestView[] = [];
	const seen = new Set<string>();
	await pages<StandingRequestsView>(
		grant,
		requests(id),
		signal,
		({ requests }) => {
			for (const row of requests) {
				check(row.taskId === id && row.id && !seen.has(row.id));
				seen.add(row.id);
				if (row.status !== "pending") continue;
				check(row.version === (row.review ? 2 : 1));
				pending.push(row);
			}
		},
	);
	return pending;
}
export async function campaigns(
	grant: TaskGrant,
	task: TaskSummaryView,
	signal: AbortSignal,
) {
	const rows: CampaignRow[] = [];
	const seen = new Set<string>();
	let count: number | undefined;
	await pages<CampaignHistoryView>(
		grant,
		campaignPath(task.id),
		signal,
		(page) => {
			count ??= page.matches;
			check(count === page.matches && count === page.total);
			for (const row of page.campaigns) {
				check(campaignSession(task, row) && !seen.has(row.conversationId));
				seen.add(row.conversationId);
				rows.push(row);
			}
		},
	);
	check(
		rows.length === count &&
			new Set(rows.map((row) => row.number)).size === count,
	);
	return rows;
}
export const todoPath = (id: string, cid: string) =>
	`${taskPath(id)}/campaigns/${encodeURIComponent(cid)}/todos`;
export async function unfinished(
	grant: TaskGrant,
	id: string,
	cid: string,
	signal: AbortSignal,
) {
	const rows: TaskTodoView[] = [];
	const seen = new Set<string>();
	await pages<TaskTodosView>(grant, todoPath(id, cid), signal, ({ todos }) => {
		for (const item of todos) {
			check(item.id && !seen.has(item.id));
			seen.add(item.id);
			if (item.result === null && item.completedAt === null) rows.push(item);
		}
	});
	return rows;
}

export type StandingAction =
	| { action: "request"; body: StandingRequestInput }
	| { action: "cancel" | "refuse"; request: StandingRequestView }
	| {
			action: "confirm";
			request: StandingRequestView;
			body: StandingConfirmInput;
			assignmentVersion: number;
	  };

// Responses from the API and stored JSONB can have different member order.
function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (
		!a ||
		!b ||
		typeof a !== "object" ||
		typeof b !== "object" ||
		Array.isArray(a) !== Array.isArray(b)
	)
		return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) && same(Reflect.get(a, key), Reflect.get(b, key)),
		)
	);
}
export function sameRequest(a: StandingRequestView, b: StandingRequestView) {
	return same(a, b);
}
function decided(
	row: StandingRequestView,
	operation: Exclude<StandingAction, { action: "request" }>,
) {
	const { request, action } = operation;
	const status =
		action === "confirm"
			? "confirmed"
			: action === "cancel"
				? "cancelled"
				: "refused";
	return (
		request.status === "pending" &&
		row.status === status &&
		row.version === request.version + 1 &&
		!!row.decidedAt &&
		sameRequest(request, {
			...row,
			status: "pending",
			version: request.version,
			decidedAt: null,
		})
	);
}

/** A timed-out response never triggers another POST. Only the immutable settings,
 * not the task's new status or today's live schedules, can prove the same decision. */
export async function reconcile(
	grant: TaskGrant,
	operation: Exclude<StandingAction, { action: "request" }>,
	signal: AbortSignal,
) {
	const { request } = operation;
	const row = await grant.access<StandingRequestView>(exact(request), signal);
	check(row.id === request.id && row.taskId === request.taskId);
	if (row.status === "pending") {
		if (sameRequest(request, row)) return "pending";
		// A coordinator may have reviewed the proposal while the owner declined it.
		check(request.version === 1 && row.version === 2 && row.review);
		return "revised";
	}
	if (!decided(row, operation)) return "different";
	if (operation.action === "confirm") {
		const { settings } = await grant.access<StandingView>(
			`${taskPath(request.taskId)}/standing`,
			signal,
		);
		const { timeZone, assignmentVersion, ...saved } = settings;
		if (
			!timeZone ||
			(assignmentVersion !== undefined &&
				assignmentVersion !== operation.assignmentVersion) ||
			!same(saved, {
				...operation.body,
				id: request.id,
				taskId: request.taskId,
			})
		)
			return "different";
	}
	return "saved";
}

export async function submitStanding(
	grant: TaskGrant,
	task: TaskSummaryView,
	operation: StandingAction,
	signal: AbortSignal,
	live: () => boolean,
	posting: () => void,
	retryingRequest = false,
) {
	const detail = await grant.access<TaskSummaryView>(taskPath(task.id), signal);
	check(
		live() &&
			detail.id === task.id &&
			!detail.standing &&
			detail.status === "open" &&
			detail.version === task.version &&
			detail.assignmentVersion === task.assignmentVersion &&
			detail.assignee === task.assignee,
	);
	if (operation.action === "request") {
		const { body } = operation;
		if (retryingRequest) {
			const fresh = await inbox(grant, task.id, signal);
			check(live());
			const pending = fresh.find(
				(row) => row.conversationId === (body.conversationId ?? null),
			);
			if (pending) {
				// A knight's proposal blocks a new request but cannot acknowledge ours.
				check(pending.agent === null);
				return "found";
			}
			if (body.conversationId) {
				const history = await campaigns(grant, detail, signal);
				check(
					live() &&
						history.some(
							(row) =>
								row.conversationId === body.conversationId && !row.closed,
						),
				);
			}
		}
		posting();
		const row = await grant.access<StandingRequestView>(
			requests(task.id),
			undefined,
			body,
		);
		check(
			row.id &&
				row.taskId === task.id &&
				row.agent === null &&
				row.conversationId === (body.conversationId ?? null),
		);
		// An idempotent retry may rediscover a request that was already decided.
		if (row.status !== "pending") {
			check(
				retryingRequest &&
					row.decidedAt &&
					["confirmed", "refused", "cancelled"].includes(row.status),
			);
			return "found";
		}
		return;
	}
	const { request, action } = operation;
	check(request.taskId === task.id && request.status === "pending");
	if (action === "confirm") {
		const { source, taskVersion } = operation.body;
		check(request.review && taskVersion === detail.version);
		const open = (await campaigns(grant, detail, signal)).filter(
			(row) => !row.closed,
		);
		check(
			source === null
				? !open.length
				: open.some((row) => row.conversationId === source),
		);
	}
	const current = await grant.access<StandingRequestView>(
		exact(request),
		signal,
	);
	check(live() && sameRequest(request, current));
	posting();
	const receipt = await grant.access<StandingRequestView>(
		`${exact(request)}/${action}`,
		undefined,
		action === "confirm" ? operation.body : { version: request.version },
	);
	check(decided(receipt, operation));
}
