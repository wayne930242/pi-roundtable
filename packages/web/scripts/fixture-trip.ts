import type {
	El,
	Id,
	Kind,
	Query,
	SpaceDef,
	Vals,
} from "../src/space/types.ts";
import type { SeedRecord } from "../src/testing/space-seed.ts";

/**
 * Three days in a town, as somebody could have asked for them: a Space of the parts for layout,
 * marks and filters. All of it is invented.
 */

export const tripName = "台南三天";
const DAYS = ["1/1 週五", "1/2 週六", "1/3 週日"] as const;
const ALL = "都看";
const SORTS = ["吃的", "逛的", "看的"];
const COSTS = ["車票", "住宿", "吃的", "門票"];
const BOOKED = "已訂";
const OPEN = "還沒訂";

const kinds: Kind[] = [
	{
		id: "stop",
		name: "行程",
		show: "{time} {name}",
		fields: [
			{ id: "day", name: "哪一天", type: "choice", choices: [...DAYS] },
			{ id: "time", name: "幾點", type: "text" },
			{ id: "name", name: "做什麼", type: "text" },
			{ id: "note", name: "備註", type: "text", optional: true },
			{
				id: "state",
				name: "訂了沒",
				type: "choice",
				choices: [BOOKED, OPEN, "雨天備案"],
				optional: true,
			},
		],
	},
	{
		id: "thing",
		name: "要準備的",
		show: "{name}",
		fields: [
			{ id: "name", name: "要準備什麼", type: "text" },
			{ id: "done", name: "好了", type: "check", optional: true },
		],
	},
	{
		id: "place",
		name: "想去的地方",
		show: "{name}",
		fields: [
			{ id: "name", name: "名字", type: "text" },
			{ id: "sort", name: "哪一種", type: "choice", choices: SORTS },
			{
				id: "far",
				name: "從旅店過去",
				type: "number",
				min: 0,
				max: 240,
				unit: "分鐘",
			},
			{ id: "slot", name: "排在什麼時候", type: "text", optional: true },
			{ id: "free", name: "還沒排", type: "check", optional: true },
		],
	},
	{
		id: "cost",
		name: "花費",
		show: "{much}",
		fields: [
			{ id: "much", name: "多少錢", type: "number", min: 0, unit: "元" },
			{ id: "what", name: "花在什麼", type: "text" },
			{ id: "sort", name: "哪一種", type: "choice", choices: COSTS },
		],
	},
	{
		id: "budget",
		name: "預算",
		show: "{much}",
		fields: [{ id: "much", name: "預算", type: "number", min: 0, unit: "元" }],
	},
	{
		id: "say",
		name: "打電話要說的",
		show: "{what}：{words}",
		fields: [
			{ id: "what", name: "哪一項", type: "text" },
			{ id: "words", name: "怎麼說", type: "text" },
		],
	},
];

/** One day: a line for each stop, with its time, what it is, and a mark where something is open. */
function dayOf(id: Id): Record<Id, El> {
	const at = (field: string) =>
		({ $state: `/data/${id}/row/${field}` }) as const;
	const mark = (state: string, tone?: string): El => ({
		type: "Badge",
		props: { text: at("state"), ...(tone && { tone }) },
		visible: { ...at("state"), eq: state },
	});
	return {
		[id]: {
			type: "Stack",
			props: {},
			repeat: { query: id },
			children: [`${id}_line`],
		},
		[`${id}_line`]: {
			type: "Stack",
			props: { dir: "across" },
			children: [`${id}_time`, `${id}_body`, `${id}_marks`],
		},
		[`${id}_time`]: { type: "Text", props: { text: at("time") } },
		[`${id}_body`]: {
			type: "Stack",
			props: {},
			children: [`${id}_name`, `${id}_note`],
		},
		[`${id}_name`]: { type: "Text", props: { text: at("name") } },
		[`${id}_note`]: { type: "Text", props: { text: at("note") } },
		[`${id}_marks`]: {
			type: "Stack",
			props: {},
			children: [`${id}_booked`, `${id}_open`, `${id}_rain`],
		},
		[`${id}_booked`]: mark(BOOKED, "good"),
		[`${id}_open`]: mark(OPEN, "warn"),
		[`${id}_rain`]: mark("雨天備案"),
	};
}

const spentOn = (sort: string): Query => ({
	name: sort,
	from: "cost",
	all: [{ f: "sort", op: "eq", v: sort }],
	pick: "sum",
	of: "much",
});
const share = (label: string, query: Id): El => ({
	type: "Progress",
	props: {
		label,
		value: { $state: `/data/${query}/value` },
		max: { $state: "/data/spent/value" },
	},
});
const stops = (day: string): Query => ({
	from: "stop",
	all: [{ f: "day", op: "eq", v: day }],
	pick: "rows",
	order: "old",
	limit: 100,
});

export const trip: SpaceDef = {
	v: 1,
	kinds,
	queries: {
		day1: stops(DAYS[0]),
		day2: stops(DAYS[1]),
		day3: stops(DAYS[2]),
		open: {
			name: "還沒訂",
			from: "stop",
			all: [{ f: "state", op: "eq", v: OPEN }],
			pick: "count",
		},
		says: { from: "say", pick: "rows", order: "old", limit: 20 },
		things: { from: "thing", pick: "rows", order: "old", limit: 100 },
		things_all: { name: "要準備的", from: "thing", pick: "count" },
		things_done: {
			name: "準備好的",
			from: "thing",
			all: [{ f: "done", op: "eq", v: true }],
			pick: "count",
		},
		places: { from: "place", pick: "rows", order: "old", limit: 100 },
		spent: { name: "已經花了", from: "cost", pick: "sum", of: "much" },
		budget: { name: "預算", from: "budget", pick: "last" },
		costs_n: { name: "記了幾筆", from: "cost", pick: "count" },
		costs: { from: "cost", pick: "rows" },
		cost1: spentOn("車票"),
		cost2: spentOn("住宿"),
		cost3: spentOn("吃的"),
		cost4: spentOn("門票"),
	},
	pages: [
		{
			id: "plan",
			name: "行程",
			main: ["todo", "days"],
			side: ["before", "tickets", "rain"],
			els: {
				todo: {
					type: "Stack",
					props: { dir: "across" },
					visible: { $state: "/data/open/value", gt: 0 },
					children: ["todo_note", "call"],
				},
				todo_note: {
					type: "Notice",
					props: {
						// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
						text: { $template: "還有 ${/data/open/text} 件沒訂，要先打電話。" },
						title: "記得先訂",
						tone: "warn",
					},
				},
				call: {
					type: "Dialog",
					props: { label: "訂位要說什麼", title: "訂位要說什麼" },
					children: ["call_how", "call_all"],
				},
				call_how: { type: "Text", props: { text: "打電話的時候照著說。" } },
				call_all: {
					type: "Stack",
					props: {},
					repeat: { query: "says" },
					children: ["call_one"],
				},
				call_one: {
					type: "Stack",
					props: { dir: "across" },
					children: ["call_what", "call_words"],
				},
				call_what: {
					type: "Text",
					props: { text: { $state: "/data/says/row/what" } },
				},
				call_words: {
					type: "Text",
					props: { text: { $state: "/data/says/row/words" } },
				},
				days: {
					type: "Tabs",
					props: { names: [...DAYS] },
					children: ["day1", "day2", "day3"],
				},
				...dayOf("day1"),
				...dayOf("day2"),
				...dayOf("day3"),
				before: {
					type: "Section",
					props: { title: "出發前" },
					children: ["ready", "pack"],
				},
				ready: {
					type: "Progress",
					props: {
						label: "準備好的",
						value: { $state: "/data/things_done/value" },
						max: { $state: "/data/things_all/value" },
					},
				},
				pack: {
					type: "List",
					props: { query: "things", text: "name", check: "done", add: true },
				},
				tickets: {
					type: "Fold",
					props: { title: "車票和住宿" },
					children: ["tickets_text"],
				},
				tickets_text: {
					type: "Text",
					props: {
						text: "高鐵 1/1 09:31，兩張，已付\n旅店 1/1 到 1/3，兩晚，付了訂金\n三點進房，十一點退房",
					},
				},
				rain: {
					type: "Fold",
					props: { title: "真的下大雨的話" },
					children: ["rain_text"],
				},
				rain_text: {
					type: "Text",
					props: {
						text: "1/2 上午的船改成博物館\n老街改到 1/3 早上，赤崁樓不去也沒關係",
					},
				},
			},
		},
		{
			id: "want",
			name: "想去的",
			main: ["sift", "found", "more_place"],
			side: [],
			els: {
				sift: {
					type: "Grid",
					props: { cols: 2 },
					children: ["by_name", "by_far", "by_sort", "by_free"],
				},
				by_name: {
					type: "TextField",
					props: { label: "名字裡有", at: "/ui/word" },
				},
				by_far: {
					type: "NumberField",
					props: {
						label: "從旅店過去，最多幾分鐘",
						at: "/ui/far",
						min: 5,
						max: 60,
						step: 5,
					},
				},
				by_sort: {
					type: "Choice",
					props: { label: "哪一種", at: "/ui/sort", choices: [ALL, ...SORTS] },
				},
				by_free: {
					type: "Toggle",
					props: { label: "只看還沒排的", at: "/ui/free" },
				},
				found: {
					type: "Stack",
					props: {},
					repeat: {
						query: "places",
						where: [
							{ f: "name", op: "has", at: "/ui/word" },
							{ f: "far", op: "lte", at: "/ui/far" },
							{ f: "sort", op: "eq", at: "/ui/sort", any: ALL },
							{ f: "free", op: "eq", at: "/ui/free", any: false },
						],
					},
					children: ["found_line"],
				},
				found_line: {
					type: "Stack",
					props: { dir: "across" },
					children: ["found_name", "found_sort", "found_far", "found_slot"],
				},
				found_name: {
					type: "Text",
					props: { text: { $state: "/data/places/row/name" } },
				},
				found_sort: {
					type: "Badge",
					props: { text: { $state: "/data/places/row/sort" } },
				},
				found_far: {
					type: "Text",
					// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
					props: { text: { $template: "${/data/places/row/far} 分鐘" } },
				},
				found_slot: {
					type: "Text",
					props: { text: { $state: "/data/places/row/slot" } },
				},
				more_place: {
					type: "Dialog",
					props: { label: "加一個地方", title: "加一個想去的地方" },
					children: ["add_place"],
				},
				add_place: {
					type: "Entry",
					props: { title: "哪裡", kinds: ["place"] },
				},
			},
		},
		{
			id: "money",
			name: "花費",
			main: ["sum", "used", "both"],
			side: ["add_cost", "money_line", "add_budget"],
			els: {
				sum: {
					type: "Numbers",
					props: { lead: "spent", rest: ["budget", "costs_n"] },
				},
				used: {
					type: "Progress",
					props: {
						label: "用了多少預算",
						value: { $state: "/data/spent/value" },
						max: { $state: "/data/budget/value" },
					},
				},
				both: {
					type: "Grid",
					props: { cols: 2 },
					children: ["where_to", "each"],
				},
				where_to: {
					type: "Section",
					props: { title: "花在哪裡" },
					children: ["share1", "share2", "share3", "share4"],
				},
				share1: share("車票", "cost1"),
				share2: share("住宿", "cost2"),
				share3: share("吃的", "cost3"),
				share4: share("門票", "cost4"),
				each: {
					type: "Table",
					props: {
						title: "每一筆",
						queries: ["costs"],
						columns: ["much", "what"],
					},
				},
				add_cost: {
					type: "Entry",
					props: { title: "記一筆花費", kinds: ["cost"] },
				},
				money_line: { type: "Divider", props: {} },
				add_budget: {
					type: "Fold",
					props: { title: "改預算" },
					children: ["set_budget"],
				},
				set_budget: {
					type: "Entry",
					props: { title: "新的預算", kinds: ["budget"] },
				},
			},
		},
	],
};

const PLAN: [
	day: number,
	time: string,
	name: string,
	note: string,
	state?: string,
][] = [
	[0, "09:31", "高鐵，台北到台南", "兩張靠窗，11:20 到", BOOKED],
	[0, "12:00", "旅店放行李", "三點以後才能進房"],
	[0, "14:00", "美術館", "先看二館，累了就在中庭坐一下"],
	[0, "18:30", "小卷米粉", "不收訂位，早點去排"],
	[1, "09:00", "四草搭船", "現場買票，要排隊"],
	[1, "12:30", "安平，邊走邊吃", "豆花留到最後"],
	[1, "15:00", "林百貨", "下雨就提早來", "雨天備案"],
	[1, "18:30", "晚餐，海產", "兩個人，靠裡面的桌子", OPEN],
	[2, "09:30", "赤崁樓", "開門就進去，人少"],
	[2, "12:00", "牛肉湯", "和旅店同一條路"],
	[2, "17:05", "高鐵，台南到台北", "12/28 早上開賣", OPEN],
];
const PACK: [name: string, done: boolean][] = [
	["身分證和健保卡", true],
	["雨傘", true],
	["相機充電", false],
	["跟林雅婷確認集合時間", true],
	["旅店附近的早餐", false],
	["行動電源", true],
];
const PLACES: [name: string, sort: string, far: number, slot?: string][] = [
	["神農街", "逛的", 10],
	["冬瓜茶老店", "吃的", 5],
	["美術館", "看的", 6, "1/1 下午"],
	["林百貨", "逛的", 7, "1/2 下午"],
	["水仙宮市場", "吃的", 9],
	["藍晒圖", "看的", 12],
	["安平豆花", "吃的", 22, "1/2 中午"],
	["漁光島", "逛的", 24],
	["奇美博物館", "看的", 25],
	["四草搭船", "逛的", 30, "1/2 上午"],
];
const COST: [much: number, what: string, sort: string][] = [
	[2700, "高鐵去程兩張", "車票"],
	[2000, "旅店訂金", "住宿"],
	[400, "美術館門票兩張", "門票"],
];
const SAY = [
	["哪一天", "1/2 週六，晚上六點半"],
	["幾個人", "兩位，想坐靠裡面的桌子"],
	["先說好", "有一位不吃牛"],
	["留的名字", "陳先生"],
];

/** What stands in it, in the order it was written: a minute apart, the last one an hour ago. */
export function tripRecords(until = Date.now() - 3_600_000): SeedRecord[] {
	const all: { kind: Id; vals: Vals }[] = [
		...PLAN.map(([day, time, name, note, state]) => ({
			kind: "stop",
			vals: { day: DAYS[day] ?? "", time, name, note, ...(state && { state }) },
		})),
		...PACK.map(([name, done]) => ({ kind: "thing", vals: { name, done } })),
		...PLACES.map(([name, sort, far, slot]) => ({
			kind: "place",
			vals: { name, sort, far, slot: slot ?? "還沒排", free: !slot },
		})),
		...COST.map(([much, what, sort]) => ({
			kind: "cost",
			vals: { much, what, sort },
		})),
		{ kind: "budget", vals: { much: 14_000 } },
		...SAY.map(([what = "", words = ""]) => ({
			kind: "say",
			vals: { what, words },
		})),
	];
	return all.map((one, index) => ({
		...one,
		at: new Date(until - (all.length - index) * 60_000).toISOString(),
	}));
}
