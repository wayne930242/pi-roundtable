import type { SpaceCover } from "./api-types.ts";
import { isPart, placed } from "./parts.ts";
import type { Query, QueryAnswer, SpaceDef } from "./types.ts";

const BARS = 7;
const TICKS = 4;

/** What a Space's cover shows, asked of its first page. */
export async function coverOf(
	def: SpaceDef,
	ask: (query: Query) => Promise<QueryAnswer>,
): Promise<SpaceCover | null> {
	const [first] = def.pages;
	if (!first) return null;
	const parts = placed(first);
	const queryOf = (id: string | undefined) =>
		id === undefined ? undefined : def.queries[id];
	const numbers = queryOf(parts.find(isPart("Numbers"))?.props.lead);
	const chart = queryOf(parts.find(isPart("Chart"))?.props.query);
	const list = parts.find(isPart("List"))?.props;
	const items = queryOf(list?.query);

	const lead = numbers && (await ask(numbers));
	const bars =
		chart &&
		(await ask({
			...chart,
			order: "old",
			limit: Math.min(chart.limit ?? BARS, BARS),
		}));
	const ticks =
		list &&
		items &&
		(await ask(items)).rows.map(({ vals }) => vals[list.check] === true);
	return {
		lead: lead
			? {
					name: lead.name,
					...(lead.unit !== undefined && { unit: lead.unit }),
					text: lead.text,
					when: lead.when,
				}
			: null,
		bars: bars?.rows.flatMap(({ value }) => value ?? []) ?? [],
		list: ticks
			? {
					ticks: ticks.slice(0, TICKS),
					left: ticks.filter((ticked) => !ticked).length,
				}
			: null,
	};
}
