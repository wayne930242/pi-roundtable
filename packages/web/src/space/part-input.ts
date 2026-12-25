import type { Id, Page, PartProps, SpaceDef } from "./types.ts";

/** The database does not keep the keys of an object in their original order. */
export const stable = (value: unknown): string =>
	JSON.stringify(value, (_, one: unknown) =>
		one && typeof one === "object" && !Array.isArray(one)
			? Object.fromEntries(
					Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: one,
	);

/** The answers a frame receives, including the fields present in each row. */
export function readingOf(
	def: SpaceDef,
	reads: readonly Id[],
	writes: readonly Id[] = [],
): string {
	const queries = reads.map((id) => [id, def.queries[id]] as const);
	const kinds = new Set([
		...writes,
		...queries.flatMap(([, q]) => [q?.from, q?.onDays?.from]),
	]);
	return stable([
		queries,
		Object.fromEntries(
			def.kinds.filter((k) => kinds.has(k.id)).map((k) => [k.id, k]),
		),
	]);
}

/** Everything a trial covers, including which column, box and tab the part stands in. */
export function partInput(def: SpaceDef, id: Id): string | undefined {
	const page = def.pages.find(({ els }) => els[id]?.type === "Custom");
	const part = page?.els[id];
	if (!page || !part) return;
	const {
		reads = [],
		adds = [],
		changes = [],
	} = part.props as PartProps["Custom"];
	const inputs = new Set(reads);
	const path: unknown[] = [];
	const visited = new Set<Id>();
	let child = id;
	while (!visited.has(child)) {
		visited.add(child);
		const el = page.els[child];
		if (!el) break;
		const { children: _, ...own } = el;
		const condition = el.visible?.$state?.match(/^\/data\/([^/]+)\//)?.[1];
		if (condition) inputs.add(condition);
		if (el.repeat) inputs.add(el.repeat.query);
		const [parent, index] = place(page, child);
		path.push([child, own, index]);
		if (!parent) break;
		child = parent;
	}
	return stable([
		page.id,
		path,
		readingOf(def, [...inputs], [...adds, ...changes]),
	]);
}

function place(page: Page, id: Id): [Id | undefined, number] {
	for (const [parent, el] of Object.entries(page.els)) {
		const at = el.children?.indexOf(id) ?? -1;
		if (at >= 0) return [parent, at];
	}
	// Main positions count up from zero, side positions down from -1.
	const at = page.main.indexOf(id);
	return [undefined, at >= 0 ? at : -1 - page.side.indexOf(id)];
}
