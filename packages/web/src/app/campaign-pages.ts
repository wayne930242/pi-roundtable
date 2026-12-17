import type { TaskLedgerView, TaskSession } from "pi-roundtable";
import type {
	TaskCampaignDetailView,
	TaskCampaignsView,
	TaskClosingsView,
	TaskClosingView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { invalid, missing } from "./task-http.ts";
import { type PageAccess, pageParameters, TaskCursors } from "./task-pages.ts";

type Resource = "campaigns" | "closings";
type Closing = Awaited<
	ReturnType<NonNullable<TaskLedgerView["closeCampaign"]>>
>;

function reference(
	task: string,
	row: Pick<
		TaskSession,
		"taskId" | "conversationId" | "assignmentVersion" | "agent"
	>,
) {
	const { taskId, conversationId, agent, assignmentVersion } = row;
	if (taskId !== task) throw missing();
	return { taskId, conversationId, agent, assignmentVersion };
}

function campaign(task: string, row: TaskSession & { startedAt: Date }) {
	return {
		...reference(task, row),
		createdAt: row.createdAt.toISOString(),
		startedAt: row.startedAt.toISOString(),
	};
}

function closing(task: string, row: Closing): TaskClosingView {
	const { closedAt, result, evidence, unfinished } = row;
	return {
		...reference(task, row),
		closedAt: closedAt.toISOString(),
		result,
		evidence,
		unfinished,
	};
}

async function detail(
	book: TaskLedgerView,
	kind: Resource,
	taskId: string,
	id: string,
) {
	if (kind === "closings") {
		const record = await book.closing?.(taskId, id);
		if (!record || record.conversationId !== id) throw missing();
		return closing(taskId, record);
	}
	const record = await book.campaign?.(id, taskId);
	if (!record || record.conversationId !== id) throw missing();
	const { version, title, description, handoff } = record.brief;
	const { role, text } = record.opening;
	return {
		...campaign(taskId, record),
		brief: { version, title, description, handoff },
		opening: { role, text },
	} satisfies TaskCampaignDetailView;
}

/** Both collections refer to a single task. No unbounded fallback on older
 * hosts, and no mapping from a page position to a conversation id. */
export class CampaignPages {
	readonly #cursors = new TaskCursors();

	async read(
		params: URLSearchParams,
		admission: Authenticated,
		access: PageAccess,
		taskId: string,
		kind: Resource,
		id?: string,
	) {
		const { book, recheck, veto } = access;
		const drafts = access.handoffs();
		const check = async () => {
			await recheck(() => drafts.requireTask(taskId));
			// The original login or gate can change while the source resolves.
			await recheck();
		};
		if (id !== undefined) {
			if (!id || params.size) throw invalid();
			await check();
			if (veto()) throw missing();
			const result = await detail(book, kind, taskId, id);
			await check();
			if (veto()) throw missing();
			return json(result);
		}
		const { query, limit, cursor } = pageParameters(params);
		const { after, expires, issue } = this.#cursors.open(
			admission,
			access.password,
			{ taskId, kind, query },
			cursor,
		);
		const filter = { taskId, query, limit, ...(after && { cursor: after }) };
		await check();
		if (veto() || expires <= Date.now()) throw missing();
		const result =
			kind === "campaigns"
				? await book.listCampaignsPage?.(filter)
				: await book.listClosingsPage?.(filter);
		if (!result) throw missing();
		await check();
		if (veto() || expires <= Date.now()) throw missing();
		const paging = result.more
			? ({ more: true, cursor: issue(result.cursor) } as const)
			: ({ more: false } as const);
		if ("campaigns" in result)
			return json({
				campaigns: result.campaigns.map((row) => ({
					...campaign(taskId, row),
					title: row.title,
				})),
				...paging,
			} satisfies TaskCampaignsView);
		return json({
			closings: result.closings.map((row) => closing(taskId, row)),
			...paging,
		} satisfies TaskClosingsView);
	}
}
