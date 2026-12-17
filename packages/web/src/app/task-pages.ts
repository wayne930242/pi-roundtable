import type { TaskLedgerView, TaskSummary } from "pi-roundtable";
import type { TaskWorkView } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { PAGE_LIMIT } from "./room-log.ts";
import { SearchCursors, searchContext } from "./search-cursor.ts";
import { invalid, missing } from "./task-http.ts";
import type { WorkHandoff } from "./work-handoff.ts";

interface Position {
	after: string;
	expires: number;
}

interface PageAccess {
	book: TaskLedgerView;
	password: boolean;
	recheck(check?: () => Promise<void>): Promise<void>;
	veto(): boolean;
	handoffs(): WorkHandoff;
}

function parameters(params: URLSearchParams) {
	for (const key of params.keys()) {
		if (
			!["query", "status", "previews", "limit", "cursor"].includes(key) ||
			params.getAll(key).length !== 1
		)
			throw invalid();
	}
	const count = params.get("limit") ?? String(PAGE_LIMIT);
	if (!/^[1-9][0-9]*$/.test(count) || Number(count) > PAGE_LIMIT)
		throw invalid();
	const query = params.get("query") ?? "";
	const status = params.get("status");
	const previews = params.get("previews") ?? "0";
	const cursor = params.get("cursor");
	if (
		status !== null &&
		status !== "open" &&
		status !== "completed" &&
		status !== "archived"
	)
		throw invalid();
	if (
		query.includes("\0") ||
		(previews !== "0" && previews !== "1") ||
		cursor === ""
	)
		throw invalid();
	const filters: NonNullable<Parameters<TaskLedgerView["list"]>[0]> = {
		query,
		previews: previews === "1",
		...(status && { status }),
	};
	return { filters, limit: Number(count), cursor };
}

/** The ledger cannot authorize a room source. Fill the requested slots from bounded
 * keyset reads, then require one more *readable* task before advertising a next page.
 * Never save a summary or a source grant in the continuation. */
export class TaskPages {
	readonly #cursors = new SearchCursors<Position>();

	async read(
		params: URLSearchParams,
		admission: Authenticated,
		access: PageAccess,
	) {
		const { book, recheck, handoffs, veto } = access;
		if (!book.listPage) throw missing();
		const { filters, limit, cursor } = parameters(params);
		// A password cookie identifies a login by its signed subject and expiry.
		// OIDC has a session id; a verifier may renew its expiry on each request.
		const login = access.password
			? admission.expiresAt?.getTime()
			: admission.session;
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
		let after = position?.after;
		let tasks: TaskSummary[] = [];
		let work: Map<string, TaskWorkView> | undefined;
		let drafts: WorkHandoff | undefined;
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
			await recheck(async () => {
				if (!candidates.some((task) => task.work)) return;
				drafts ??= handoffs();
				// An earlier draft can lose its source while we are filling the page.
				work = await drafts.views(candidates);
			});
			if (veto() || expires <= Date.now()) throw missing();
			tasks = candidates.filter((task) => !task.work || work?.has(task.id));
			if (tasks.length > limit && after) {
				tasks.pop();
				return {
					tasks,
					work,
					paging: {
						more: true,
						cursor: this.#cursors.issue(context, { after, expires }),
					},
				};
			}
			if (!batch.more) return { tasks, work, paging: { more: false } };
			after = batch.cursor;
		}
	}
}
