import type { Page, SpaceDef } from "../src/space/types.ts";
import { HAN } from "./fixture-knight.ts";

// The Builder of the fixture (FIXTURE_TASKS=1 FIXTURE_SPACES=1): a script in the place of the model,
// so that the Helper can be walked through with no login. Its answers go through the host's own
// checks, drawing and build. What it does goes by the words it is asked with:
//
//   a question mark at the end   it asks something back
//   "impossible"                 it never answers with a plan, so it fails
//   "take away"                  the last page goes
//   "a lot"                      the open Space changes in more ways than its drawing shows
//   anything else                a page for walks; asked again before that is built, with the form first

/** What `messageOf` writes, as far as the script reads it. */
interface Asked {
	request: string;
	space: { definition: SpaceDef } | null;
	drawn?: unknown;
}
export const forBuilder = (
	message: object,
): message is Asked & Record<string, unknown> =>
	"request" in message && "talk" in message;

const WORDS = {
	en: {
		ask: "Do you mean the walks you take by day, or at night?",
		will: "There will be a page for your walks: how far this week, a chart of the last 30 days, and a form for each one.",
		first:
			"The page for your walks opens with the form, and the numbers follow it.",
		did: "Has a page for walks now",
		gone: "The page {name} will be gone, and the others stay as they are.",
		less: "Took away a page",
		much: "The Space has another name, cover and order, and the page {name} another look.",
		other: "Another {name}",
		name: "Walks",
		kind: "Walk",
		far: "Distance",
		note: "Note",
		week: "Last 7 days",
		count: "Walks in 30 days",
		chart: "Each walk",
		form: "Add a walk",
		notes: ["how far", "add one here"],
	},
	zh: {
		ask: "你說的是白天的散步，還是晚上的？",
		will: "會多一頁「散步」，看得到這星期走多遠、最近 30 天每一次，也能當場記一筆。",
		first: "「散步」一打開就能記一筆，走多遠放在下面。",
		did: "多了「散步」這一頁",
		gone: "「{name}」這一頁會拿掉，其他頁都不變。",
		less: "拿掉了一頁",
		much: "空間會換名字、封面和順序，「{name}」這一頁也會重排。",
		other: "新的{name}",
		name: "散步",
		kind: "散步",
		far: "距離",
		note: "備註",
		week: "最近 7 天",
		count: "30 天走了幾次",
		chart: "每一次",
		form: "記一次散步",
		notes: ["走了多遠", "當場記"],
	},
};

/** An answer as a model gives it: text that holds one JSON object. */
export function builderAnswer({ request, space, drawn }: Asked): string {
	const words = WORDS[HAN.test(request) ? "zh" : "en"];
	if (/[?？]\s*$/.test(request)) return JSON.stringify({ say: words.ask });
	if (/impossible|不可能/i.test(request)) return "Let me think about that.";
	const live = space?.definition.pages ?? [];
	const last = live.at(-1);
	if (/take away|拿掉/i.test(request) && last && live.length > 1)
		return JSON.stringify({
			will: words.gone.replace("{name}", last.name),
			did: words.less,
			pages: live.slice(0, -1).map(({ id }) => ({ keep: id })),
			drop: [last.id],
			show: live[0]?.id,
			notes: [],
		});
	const [first] = live;
	if (/a lot|很多/i.test(request) && first)
		return manyAtOnce(words, live, first);
	const page = walks(words, drawn !== undefined);
	return JSON.stringify({
		will: drawn === undefined ? words.will : words.first,
		did: words.did,
		...(!space && { name: words.name, cloth: "ink" }),
		kinds: [
			{
				id: "walk",
				name: words.kind,
				show: "{km}",
				fields: [
					{
						id: "km",
						name: words.far,
						type: "number",
						min: 0,
						max: 100,
						step: 0.1,
						unit: "km",
					},
					{ id: "note", name: words.note, type: "text", optional: true },
				],
			},
		],
		queries: {
			walk_week: {
				name: words.week,
				from: "walk",
				days: 7,
				pick: "sum",
				of: "km",
			},
			walk_count: {
				name: words.count,
				from: "walk",
				days: 30,
				pick: "count",
			},
			walk_month: { from: "walk", days: 30, pick: "rows", order: "old" },
		},
		pages: [
			...live.flatMap(({ id }) => (id === page.id ? [] : { keep: id })),
			page,
		],
		show: page.id,
		notes: [
			{ el: "walk_totals", lines: [words.notes[0]] },
			{ el: "walk_add", lines: [words.notes[1]] },
		],
	});
}

/** The first page turned over and without its last part, and the Space around it another. */
function manyAtOnce(
	words: (typeof WORDS)["en"],
	live: readonly Page[],
	first: Page,
): string {
	const other = (name: string) => words.other.replace("{name}", name);
	const last = [...first.main, ...first.side].at(-1) ?? "";
	const { [last]: _, ...els } = first.els;
	const left = (ids: readonly string[]) =>
		ids.filter((id) => id !== last).toReversed();
	return JSON.stringify({
		will: words.much.replace("{name}", first.name),
		did: words.much.replace("{name}", first.name),
		name: other(words.name),
		cloth: "wine",
		pages: [
			...live
				.slice(1)
				.toReversed()
				.map(({ id }) => ({ keep: id })),
			{
				...first,
				name: other(first.name),
				main: left(first.main),
				side: left(first.side),
				els,
			},
		],
		show: first.id,
		notes: [],
	});
}

function walks(words: (typeof WORDS)["en"], formFirst: boolean): Page {
	const numbers = ["walk_totals", "walk_chart"];
	return {
		id: "walks",
		name: words.name,
		main: formFirst ? ["walk_add", ...numbers] : numbers,
		side: formFirst ? [] : ["walk_add"],
		els: {
			walk_totals: {
				type: "Numbers",
				props: { lead: "walk_week", rest: ["walk_count"] },
			},
			walk_chart: {
				type: "Chart",
				props: { title: words.chart, form: "bars", query: "walk_month" },
			},
			walk_add: {
				type: "Entry",
				props: { title: words.form, kinds: ["walk"] },
			},
		},
	};
}
