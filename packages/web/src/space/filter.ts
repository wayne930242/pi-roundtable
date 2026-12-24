import type {
	Id,
	Literal,
	QueryRow,
	SpaceDef,
	SpaceState,
	Where,
} from "./types.ts";

/** Which rows a page shows for what the person typed or chose on it. Nothing here asks the server. */

const plain = (text: string) => text.normalize("NFKC").trim().toLowerCase();

function keeps(
	{ f, op, at, any }: Where,
	row: QueryRow,
	ui: SpaceState["ui"],
): boolean {
	const name = at.slice("/ui/".length);
	const chosen = Object.hasOwn(ui, name) ? ui[name] : undefined;
	if (chosen === undefined || chosen === any || Number.isNaN(chosen))
		return true;
	if (typeof chosen === "string" && plain(chosen) === "") return true;
	const value: Literal | undefined = Object.hasOwn(row.vals, f)
		? row.vals[f]
		: typeof chosen === "boolean"
			? false
			: undefined;
	if (value === undefined) return false;
	if (op === "eq") return value === chosen;
	if (op === "has") return plain(`${value}`).includes(plain(`${chosen}`));
	if (typeof value !== "number" || typeof chosen !== "number") return false;
	return op === "lte" ? value <= chosen : value >= chosen;
}

/** The rows that meet every condition, in the order they came. */
export const rowsShown = (
	rows: readonly QueryRow[],
	where: readonly Where[] | undefined,
	ui: SpaceState["ui"],
): QueryRow[] =>
	rows.filter((row) => (where ?? []).every((one) => keeps(one, row, ui)));

/** `SpaceState.shown`: to be worked out again whenever `/data` or `/ui` changes. */
export function shownOf(
	def: SpaceDef,
	{ data, ui }: Pick<SpaceState, "data" | "ui">,
): SpaceState["shown"] {
	const shown: Record<Id, QueryRow[]> = {};
	for (const page of def.pages)
		for (const [id, { repeat }] of Object.entries(page.els))
			if (repeat?.where)
				shown[id] = rowsShown(data[repeat.query]?.rows ?? [], repeat.where, ui);
	return shown;
}
