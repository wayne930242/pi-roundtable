import type { CheckOptions, SpaceDef } from "../types.ts";

/** What a host of the example offers. All of it is invented. */
export const healthHost: CheckOptions = {
	runner: false,
	sources: {
		watch: {
			name: "手錶",
			series: {
				sleep: { name: "睡眠", as: "minutes" },
				hrv: { name: "心率變異", unit: "毫秒" },
				rhr: { name: "靜止心率", unit: "下" },
				steps: { name: "步數", unit: "步" },
			},
		},
	},
	agents: ["health"],
	schedules: ["daily-recovery"],
};

const short = [{ f: "value", op: "lt" as const, v: 390 }];
const enough = [{ f: "value", op: "gte" as const, v: 390 }];
const high = [
	{ f: "sys", op: "gt" as const, v: 135 },
	{ f: "dia", op: "gt" as const, v: 85 },
];

/** A Space for health records: every kind of query, and four pages of the parts it is made for. */
export const health: SpaceDef = {
	v: 1,
	kinds: [
		{
			id: "bp",
			name: "血壓",
			show: "{sys}/{dia}",
			flag: { label: "偏高", any: high },
			fields: [
				{
					id: "sys",
					name: "收縮壓",
					type: "number",
					min: 50,
					max: 260,
					unit: "毫米汞柱",
				},
				{ id: "dia", name: "舒張壓", type: "number", min: 30, max: 180 },
				{ id: "note", name: "備註", type: "text", optional: true },
			],
		},
		{
			id: "kg",
			name: "體重",
			show: "{kg}",
			fields: [
				{
					id: "kg",
					name: "體重",
					type: "number",
					min: 20,
					max: 300,
					step: 0.1,
					unit: "公斤",
				},
				{ id: "note", name: "備註", type: "text", optional: true },
			],
		},
	],
	queries: {
		sleep_last: { name: "昨晚睡了", from: "source:watch.sleep", pick: "last" },
		hrv_last: { from: "source:watch.hrv", pick: "last" },
		rhr_last: { from: "source:watch.rhr", pick: "last" },
		steps_last: { from: "source:watch.steps", pick: "last" },
		bp_last: { from: "bp", pick: "last" },
		sleep_7: {
			from: "source:watch.sleep",
			days: 7,
			pick: "rows",
			order: "old",
		},
		sleep_n: {
			from: "source:watch.sleep",
			days: 14,
			pick: "rows",
			order: "old",
		},
		hrv_n: { from: "source:watch.hrv", days: 14, pick: "rows", order: "old" },
		short_count: {
			from: "source:watch.sleep",
			days: 30,
			all: short,
			pick: "count",
		},
		hrv_short: {
			from: "source:watch.hrv",
			days: 30,
			onDays: { from: "source:watch.sleep", all: short },
			pick: "avg",
			of: "value",
		},
		hrv_other: {
			from: "source:watch.hrv",
			days: 30,
			onDays: { from: "source:watch.sleep", all: enough },
			pick: "avg",
			of: "value",
		},
		bp_month: { from: "bp", days: 31, pick: "rows", order: "old" },
		bp_sys: { from: "bp", days: 31, pick: "avg", of: "sys" },
		bp_dia: { from: "bp", days: 31, pick: "avg", of: "dia" },
		bp_over: { from: "bp", days: 31, any: high, pick: "rows" },
		bp_count: { name: "量了", from: "bp", days: 31, pick: "count" },
		all_bp: { from: "bp", pick: "rows" },
		all_kg: { from: "kg", pick: "rows" },
	},
	pages: [
		{
			id: "today",
			name: "今天",
			main: ["nums", "sleep_week"],
			side: ["entry", "ask_health", "recovery"],
			els: {
				nums: {
					type: "Numbers",
					props: {
						lead: "sleep_last",
						rest: ["hrv_last", "rhr_last", "bp_last", "steps_last"],
						refresh: "watch",
					},
				},
				sleep_week: {
					type: "Chart",
					props: { title: "睡眠", form: "bars", query: "sleep_7", goal: 420 },
				},
				entry: {
					type: "Entry",
					props: { title: "記一筆", kinds: ["bp", "kg"] },
				},
				ask_health: {
					type: "Button",
					props: { about: "看這兩週的睡眠和心率", label: "請健康顧問分析" },
					on: {
						press: {
							do: "task",
							agent: "health",
							title: "分析這兩週的睡眠和心率",
							text: "看這兩週的睡眠和心率變異，說出看得出來的事和一個建議。",
							reads: ["sleep_n", "hrv_n"],
						},
					},
				},
				recovery: { type: "Schedule", props: { schedule: "daily-recovery" } },
			},
		},
		{
			id: "trend",
			name: "趨勢",
			main: ["hrv", "sleep"],
			side: ["finding", "ask_why"],
			els: {
				hrv: {
					type: "Chart",
					props: {
						title: "心率變異",
						form: "line",
						query: "hrv_n",
						ranges: [14, 30, 90],
					},
				},
				sleep: {
					type: "Chart",
					props: {
						title: "睡眠",
						form: "bars",
						query: "sleep_n",
						goal: 420,
						ranges: [14, 30, 90],
					},
				},
				finding: {
					type: "Text",
					props: {
						title: "看得出來的事",
						text: {
							$template:
								// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
								"這 30 天裡有 ${/data/short_count/text} 晚睡不到 6 小時半，那幾天的心率變異平均 ${/data/hrv_short/text} 毫秒，其他日子是 ${/data/hrv_other/text} 毫秒。",
						},
					},
				},
				ask_why: {
					type: "Button",
					props: {
						about: "睡得少的那幾天，有什麼共通點？",
						label: "問問看",
					},
					on: {
						press: { do: "ask", text: "睡得少的那幾天，有什麼共通點？" },
					},
				},
			},
		},
		{
			id: "bp",
			name: "血壓",
			main: ["bp_nums", "bp_chart"],
			side: ["bp_entry", "bp_high"],
			els: {
				bp_nums: {
					type: "Numbers",
					props: { lead: "bp_sys", rest: ["bp_dia", "bp_count"] },
				},
				bp_chart: {
					type: "Chart",
					props: {
						title: "這個月的血壓",
						form: "pair",
						query: "bp_month",
						limit: [135, 85],
					},
				},
				bp_entry: { type: "Entry", props: { title: "記血壓", kinds: ["bp"] } },
				bp_high: {
					type: "Table",
					props: {
						title: "超過 135/85 的",
						queries: ["bp_over"],
						columns: ["when", "text", "note"],
					},
				},
			},
		},
		{
			id: "log",
			name: "紀錄",
			main: ["all"],
			side: [],
			els: {
				all: {
					type: "Table",
					props: {
						queries: ["all_bp", "all_kg"],
						columns: ["when", "kind", "text", "note"],
					},
				},
			},
		},
	],
};
