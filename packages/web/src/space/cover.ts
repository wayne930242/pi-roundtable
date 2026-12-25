import type { SpaceCover } from "./api-types.ts";
import { isPart, placed } from "./parts.ts";
import type { SharedView } from "./shared-view.ts";
import type { Query, QueryAnswer, SpaceDef } from "./types.ts";

const BARS = 7;
const TICKS = 4;

/** What a Space's cover shows, asked of its first page. */
export async function coverOf(
	def: SpaceDef,
	ask: (query: Query) => Promise<QueryAnswer>,
	shown?: SharedView,
): Promise<SpaceCover | null> {
	const [first] = (shown?.def ?? def).pages;
	if (!first) return null;
	const parts = placed(first);
	// Pick parts from the reader's pages, but run the original query, including its private filters.
	const read = async (id: string | undefined, chart = false) => {
		if (!id || (shown && !Object.hasOwn(shown.def.queries, id))) return;
		const query = def.queries[id];
		if (!query) return;
		const answer = await ask(
			chart
				? { ...query, order: "old", limit: Math.min(query.limit ?? BARS, BARS) }
				: query,
		);
		return shown?.tell(id, answer) ?? answer;
	};
	const lead = await read(parts.find(isPart("Numbers"))?.props.lead);
	const bars = await read(parts.find(isPart("Chart"))?.props.query, true);
	const list = parts.find(isPart("List"))?.props;
	const ticks =
		list &&
		(await read(list.query))?.rows.map(({ vals }) => vals[list.check] === true);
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
					...(shown && lead && { total: ticks.length }),
					left: ticks.filter((ticked) => !ticked).length,
				}
			: null,
	};
}
