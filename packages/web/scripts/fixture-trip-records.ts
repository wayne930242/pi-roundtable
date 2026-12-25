import type { Id, Vals } from "../src/space/types.ts";
import type { SeedRecord } from "../src/testing/space-seed.ts";
import { BOOKED, DAYS, OPEN } from "./fixture-trip.ts";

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
