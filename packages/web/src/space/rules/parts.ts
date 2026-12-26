import type { El, Id, PartProps, PartType } from "../types.ts";
import { numbersOf, type Target } from "./kinds.ts";
import type { World } from "./props.ts";
import { type Raw, step } from "./reader.ts";

/** What the queries named in a part's props read; those with a fault of their own are left out. */
export function targetsOf(w: World, props: Raw): Target[] {
	const named = Array.isArray(props.queries) ? props.queries : [props.query];
	return named.flatMap((id) => w.queries.get(id as Id)?.target ?? []);
}

type Rules = {
	[T in PartType]?: (
		w: World,
		props: Partial<PartProps[T]>,
		path: string,
		el: { children: number; targets: Target[] },
	) => void;
};

/** What the props of one part must hold together, beyond each of them alone. */
const RULES: Rules = {
	Chart({ r, queries }, props, path, { targets: [target] }) {
		const { form, query, ranges, goal, limit } = props;
		const wanted = form === "pair" ? 2 : 1;
		if (target && numbersOf(target).length < wanted)
			r.add(
				"bad_chart",
				step(path, "query"),
				`\`${form}\` draws ${wanted} number field${wanted > 1 ? "s" : ""}, this query has ${numbersOf(target).length}`,
			);
		if (goal !== undefined && form !== "bars")
			r.add("bad_chart", step(path, "goal"), "`goal` is for `bars`");
		if (limit && (form === "bars" || limit.length !== wanted))
			r.add(
				"bad_chart",
				step(path, "limit"),
				"one limit for `line`, two for `pair`, none for `bars`",
			);
		const days = query && queries.get(query)?.query.days;
		if (ranges && query && queries.get(query) && !ranges.includes(days || 0))
			r.add(
				"bad_chart",
				step(path, "ranges"),
				`must include the query's own \`days\`${days ? `, ${days}` : ", which it does not have"}`,
			);
		if (ranges && new Set(ranges).size < ranges.length)
			r.add("duplicate", step(path, "ranges"), "the same day count twice");
	},
	List({ r }, { add, text, check }, path, { targets: [target] }) {
		if (!target) return;
		if (!target.kind)
			return r.add(
				"wrong_query",
				step(path, "query"),
				"a list ticks individual records, not read-only days",
			);
		const needed = [...target.fields.values()].filter(
			(field) =>
				!field.optional &&
				!field.retired &&
				field.id !== text &&
				field.id !== check,
		);
		if (add && needed.length > 0)
			r.add(
				"wrong_query",
				step(path, "add"),
				`a new line has only its text; these fields are required too: ${needed.map((field) => field.id).join(", ")}`,
			);
	},
	Tabs({ r }, { names }, path, { children }) {
		if (names && names.length !== children)
			r.add(
				"tab_count",
				step(path, "names"),
				`${names.length} names for ${children} children`,
			);
	},
	NumberField({ r }, { min, max }, path) {
		if (min !== undefined && max !== undefined && min > max)
			r.add("out_of_range", step(path, "max"), "`max` is below `min`");
	},
};

export function checkPart(
	w: World,
	el: El,
	path: string,
	targets: Target[],
): void {
	const rule = RULES[el.type] as
		| ((
				w: World,
				props: Raw,
				path: string,
				el: { children: number; targets: Target[] },
		  ) => void)
		| undefined;
	rule?.(w, el.props, path, { children: el.children?.length ?? 0, targets });
}
