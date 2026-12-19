import type { TaskLedgerView, TaskSummary } from "pi-roundtable";
import type { TaskSummaryView, TaskWorkView } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { PAGE_LIMIT } from "./room-log.ts";
import { SearchCursors, searchContext } from "./search-cursor.ts";
import { invalid, missing, type TaskGuard } from "./task-http.ts";
import type { WorkHandoff } from "./work-handoff.ts";

interface Position {
	after: string;
	expires: number;
}

export interface PageAccess extends TaskGuard {
	book: TaskLedgerView;
	password: boolean;
	handoffs(): WorkHandoff;
}

export function pageParameters(params: URLSearchParams, ...extra: string[]) {
	for (const key of params.keys()) {
		if (
			!["query", "limit", "cursor", ...extra].includes(key) ||
			params.getAll(key).length !== 1
		)
			throw invalid();
	}
	const count = params.get("limit") ?? String(PAGE_LIMIT);
	if (!/^[1-9][0-9]*$/.test(count) || Number(count) > PAGE_LIMIT)
		throw invalid();
	const query = params.get("query") ?? "";
	const cursor = params.get("cursor");
	if (query.includes("\0") || cursor === "") throw invalid();
	return { query, limit: Number(count), cursor };
}

function parameters(params: URLSearchParams) {
	const { query, limit, cursor } = pageParameters(params, "status", "previews");
	const status = params.get("status");
	const previews = params.get("previews") ?? "0";
	if (
		status !== null &&
		status !== "open" &&
		status !== "completed" &&
		status !== "archived"
	)
		throw invalid();
	if (previews !== "0" && previews !== "1") throw invalid();
	const filters: NonNullable<Parameters<TaskLedgerView["list"]>[0]> = {
		query,
		previews: previews === "1",
		...(status && { status }),
	};
	return { filters, limit, cursor };
}

/** Keep the core cursor opaque and bind it to the original web login as well. */
export class TaskCursors {
	readonly #cursors = new SearchCursors<Position>();

	open(
		admission: Authenticated,
		password: boolean,
		filters: object,
		cursor: string | null,
	) {
		// OIDC has a session id; a verifier may renew its expiry on each request.
		const login = password ? admission.expiresAt?.getTime() : admission.session;
		const context = searchContext(
			admission,
			JSON.stringify([admission.visitor.speakerId, login, filters]),
		);
		const position =
			cursor === null ? undefined : this.#cursors.read(context, cursor);
		const expires = Math.min(
			position?.expires ?? Date.now() + 15 * 60_000,
			admission.expiresAt?.getTime() ?? Infinity,
		);
		return {
			after: position?.after,
			expires,
			issue: (after: string) =>
				this.#cursors.issue(context, { after, expires }),
		};
	}
}

/** The ledger cannot authorize a room source. Fill the requested slots from bounded
 * keyset reads, then require one more *readable* task before advertising a next page.
 * Never save a summary or a source grant in the continuation. */
export class TaskPages {
	readonly #cursors = new TaskCursors();

	async read(
		params: URLSearchParams,
		admission: Authenticated,
		access: PageAccess,
		finish: (
			tasks: TaskSummary[],
			work: Map<string, TaskWorkView> | undefined,
			lookahead?: TaskSummary,
		) => Promise<{ tasks: TaskSummaryView[]; more: boolean }>,
	) {
		const { book, recheck, handoffs, veto } = access;
		// Pin the work principal before searching. A refusal only when a draft
		// matches would disclose that match.
		const drafts = handoffs();
		if (!book.listPage) throw missing();
		const { filters, limit, cursor } = parameters(params);
		const position = this.#cursors.open(
			admission,
			access.password,
			filters,
			cursor,
		);
		const { expires } = position;
		let after = position.after;
		let tasks: TaskSummary[] = [];
		await recheck();
		for (;;) {
			if (veto() || expires <= Date.now()) throw missing();
			const probe = tasks.length === limit;
			const batch = await book.listPage({
				...filters,
				limit: probe ? 1 : limit - tasks.length,
				...(after && { cursor: after }),
			});
			const candidates = [...tasks, ...batch.tasks];
			let work: Map<string, TaskWorkView> | undefined;
			// An earlier draft can lose its source while we are filling the page.
			if (candidates.some((task) => task.work))
				work = await drafts.views(candidates, access);
			else await recheck();
			if (veto() || expires <= Date.now()) throw missing();
			tasks = candidates.filter((task) => !task.work || work?.has(task.id));
			if (tasks.length > limit || !batch.more) {
				const lookahead = tasks.length > limit ? tasks.pop() : undefined;
				const page = await finish(tasks, work, lookahead);
				if (veto() || expires <= Date.now()) throw missing();
				if (page.more && page.tasks.length === limit) {
					if (!after) throw missing();
					return {
						tasks: page.tasks,
						paging: { more: true, cursor: position.issue(after) },
					};
				}
				if (!page.more && !batch.more)
					return { tasks: page.tasks, paging: { more: false } };
				// Standing counters can outlast a grant. Refill any lost slots,
				// revisiting a surviving probe as a row that now needs its own counts.
				const kept = new Set(page.tasks.map((task) => task.id));
				tasks = tasks.filter((task) => kept.has(task.id));
				if (page.more) continue;
			}
			after = batch.cursor;
		}
	}
}
