import type { TaskLedgerView } from "pi-roundtable";
import type {
	CampaignHistoryView,
	CampaignRecord,
	CampaignRow,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { invalid, missing } from "./task-http.ts";
import { type PageAccess, pageParameters, TaskCursors } from "./task-pages.ts";

type Row = Awaited<
	ReturnType<NonNullable<TaskLedgerView["listCampaignsPage"]>>
>["campaigns"][number];

function project(taskId: string, row: Row): CampaignRow {
	if (
		row.taskId !== taskId ||
		!Number.isSafeInteger(row.number) ||
		row.number < 1
	)
		throw missing();
	const {
		conversationId,
		agent,
		assignmentVersion,
		title,
		number,
		closed,
		preview,
		startedAt,
		createdAt,
	} = row;
	return {
		taskId,
		conversationId,
		agent,
		assignmentVersion,
		title,
		number,
		closed,
		preview,
		...(!closed &&
			row.webhookName !== undefined && { webhookName: row.webhookName }),
		startedAt: startedAt.toISOString(),
		createdAt: createdAt.toISOString(),
	};
}

/** A closing preview never substitutes for the exact, separately authorized receipt. */
async function exact(
	book: TaskLedgerView,
	taskId: string,
	conversationId: string,
): Promise<CampaignRecord> {
	const page = await book.listCampaignsPage?.({
		taskId,
		conversationId,
		limit: 1,
	});
	const row = page?.campaigns[0];
	if (
		!page ||
		!row ||
		row.conversationId !== conversationId ||
		page.more ||
		!book.closing
	)
		throw missing();
	const record = project(taskId, row);
	const receipt = await book.closing(taskId, conversationId);
	if (!receipt) {
		if (row.closed) throw missing();
		return { ...record, total: page.total, closing: null };
	}
	const { agent, assignmentVersion, result, evidence, unfinished, closedAt } =
		receipt;
	if (
		receipt.taskId !== taskId ||
		receipt.conversationId !== conversationId ||
		agent !== row.agent ||
		assignmentVersion !== row.assignmentVersion
	)
		throw missing();
	// A closing may have landed between the page and receipt reads.
	delete record.webhookName;
	return {
		...record,
		total: page.total,
		closed: true,
		closing: {
			taskId,
			conversationId,
			agent,
			assignmentVersion,
			result,
			evidence,
			unfinished,
			closedAt: closedAt.toISOString(),
		},
	};
}

export function supportsHistory(book: TaskLedgerView) {
	return !!(
		book.startCampaign &&
		book.workScope &&
		book.listCampaignsPage &&
		book.closing
	);
}

export class CampaignHistory {
	readonly #cursors = new TaskCursors();
	async read(
		params: URLSearchParams,
		admission: Authenticated,
		access: PageAccess,
		taskId: string,
		conversationId?: string,
	) {
		const { book } = access;
		const drafts = access.handoffs();
		const check = () => drafts.checkTask(taskId, access);
		if (conversationId !== undefined) {
			if (!conversationId || params.size) throw invalid();
			await check();
			const result = await exact(book, taskId, conversationId);
			await check();
			return json(result);
		}
		const { query, limit, cursor } = pageParameters(params, "includeClosings");
		const includeClosings = params.has("includeClosings");
		if (includeClosings && params.get("includeClosings") !== "1")
			throw invalid();
		const filter = { taskId, query, includeClosings };
		const { after, expires, issue } = this.#cursors.open(
			admission,
			access.password,
			filter,
			cursor,
		);
		await check();
		if (expires <= Date.now()) throw missing();
		const result = await book.listCampaignsPage?.({
			...filter,
			limit,
			...(after && { cursor: after }),
		});
		if (!result) throw missing();
		await check();
		if (expires <= Date.now()) throw missing();
		return json({
			campaigns: result.campaigns.map((row) => project(taskId, row)),
			total: result.total,
			matches: result.matches,
			...(result.more
				? { more: true, cursor: issue(result.cursor) }
				: { more: false }),
		} satisfies CampaignHistoryView);
	}
}
