import type { TaskTodosView, TaskTodoView } from "../../src/api-types.ts";

interface Reader {
	access<T>(path: string, signal: AbortSignal): Promise<T>;
}
function complete(ok: unknown): asserts ok {
	if (!ok) throw new Error("Incomplete standing preview");
}
/** Never publish a partial choice set: an empty prefix is not permission to transfer nothing. */
export async function pages<P extends { more: boolean; cursor?: string }>(
	grant: Reader,
	path: string,
	signal: AbortSignal,
	accept: (page: P) => void,
	check: typeof complete,
) {
	const seen = new Set<string>();
	let cursor = "";
	for (;;) {
		const page = await grant.access<P>(
			`${path}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			signal,
		);
		accept(page);
		if (page.more === false) return;
		check(page.more === true && page.cursor && !seen.has(page.cursor));
		cursor = page.cursor;
		seen.add(cursor);
	}
}

export async function unfinished(
	grant: Reader,
	path: string,
	signal: AbortSignal,
	priorAssignment: boolean,
) {
	// Reassignment empties the writable board, not the owner's transfer list.
	// Only the scoped history still contains these items, alongside results.
	const rows: TaskTodoView[] = [];
	const seen = new Set<string>();
	await pages<TaskTodosView>(
		grant,
		`${path}?limit=25${priorAssignment ? "&history=1" : ""}`,
		signal,
		({ todos }) => {
			for (const item of todos) {
				complete(item.id && !seen.has(item.id));
				seen.add(item.id);
				if (item.result === null && item.completedAt === null) rows.push(item);
			}
		},
		complete,
	);
	return rows;
}
