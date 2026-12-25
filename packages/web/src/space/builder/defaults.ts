import { numberField } from "../answers.ts";
import { SERIES_FIELD } from "../catalog.ts";
import { LIMITS } from "../limits.ts";
import type { El, Kind, Query, SpaceDef } from "../types.ts";

/** What a prop means when it is left out, for those that may say so in words as well. */
const LEFT_OUT: Partial<Record<El["type"], Readonly<Record<string, unknown>>>> =
	{
		Stack: { dir: "down" },
		Fold: { open: false },
		List: { add: false },
		Badge: { tone: "plain" },
		Notice: { tone: "plain" },
		Progress: { max: 100 },
	};

const withoutAny = <T extends object>(
	value: T,
	defaults: Readonly<Record<string, unknown>>,
): T => {
	const left = Object.entries(value).filter(
		([key, one]) => !Object.hasOwn(defaults, key) || one !== defaults[key],
	);
	return left.length === Object.keys(value).length
		? value
		: (Object.fromEntries(left) as T);
};

function queryOf(query: Query, kinds: readonly Kind[]): Query {
	const { of: _of, ...rest } = query;
	const kind = kinds.find(({ id }) => id === query.from);
	const first = kind ? numberField(rest, kind)?.id : SERIES_FIELD;
	const reads = query.pick === "rows" || query.pick === "last";
	return withoutAny(query, {
		order: "new",
		limit: LIMITS.rows,
		...(reads && first !== undefined && { of: first }),
	});
}

/** The definition with nothing said that goes without saying: two that mean the same are the same. */
export const unsaid = (def: SpaceDef): SpaceDef => ({
	...def,
	kinds: def.kinds.map((kind) => ({
		...kind,
		fields: kind.fields.map((field) => withoutAny(field, { as: "plain" })),
	})),
	queries: Object.fromEntries(
		Object.entries(def.queries).map(([id, query]) => [
			id,
			queryOf(query, def.kinds),
		]),
	),
	pages: def.pages.map((page) => ({
		...page,
		els: Object.fromEntries(
			Object.entries(page.els).map(([id, el]) => [
				id,
				{ ...el, props: withoutAny(el.props, LEFT_OUT[el.type] ?? {}) },
			]),
		),
	})),
});
