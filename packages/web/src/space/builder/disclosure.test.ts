import { expect, test } from "bun:test";
import { balcony } from "../../../scripts/fixture-balcony.ts";
import { baseOf, planOf, wholeAnswer } from "../../testing/builder-told.ts";
import { holds, rowOf, rowsAnswer } from "../answers.ts";
import { healthHost } from "../example/health.ts";
import { sharedView } from "../shared-view.ts";
import type { Query, SpaceDef } from "../types.ts";
import { type Planned, toldTurn } from "./plan.ts";

const before = () => {
	const def = structuredClone(balcony);
	def.kinds.push({
		id: "diary",
		name: "Diary",
		show: "{mood}",
		fields: [
			{ id: "mood", name: "Mood", type: "text" },
			{ id: "words", name: "Words", type: "text" },
			{ id: "score", name: "Score", type: "number" },
		],
	});
	const page = def.pages[0]!;
	def.queries.entries = { from: "diary", pick: "count" };
	page.els.plan!.props.reads = ["waters", "entries"];
	return def;
};
const draw = (live: SpaceDef, next: SpaceDef) => {
	const copy = structuredClone(next);
	delete copy.pages[0]!.els.plan!.props.code;
	return planOf(wholeAnswer(copy, "pots", { base: live }), baseOf(live), true);
};
const told = (plan: Planned, people = ["Ann", "Ben"]) => {
	const turn = toldTurn(
		{
			id: "p",
			space: "s",
			draft: null,
			at: new Date(0),
			kind: "plan",
			state: "open",
			base: 1,
			step: null,
			why: null,
			cur: 1,
			body: { text: "", plan },
		},
		{ zone: "UTC", people },
	);
	if (turn.kind !== "plan") throw new Error("not a plan");
	return turn;
};
const lines = (plan: Planned, people?: string[]) =>
	told(plan, people).also.here;
const added = (def: SpaceDef, query: Query) => {
	def.queries.extra = { name: "Watering days", ...query };
	def.pages[0]!.els.plan!.props.reads = ["waters", "entries", "extra"];
};

test("only reachable rows disclose their fields, never the parts seen by the owner alone", async () => {
	const live = before();
	const next = before();
	next.queries.rows = {
		from: "diary",
		pick: "rows",
		limit: 10,
		all: [{ f: "score", op: "lte", v: 10 }],
	};
	const page = next.pages[0]!;
	page.side.push("minimum", "cards");
	page.els.minimum = {
		type: "NumberField",
		props: { at: "/ui/min", label: "Minimum", min: 1, max: 8 },
	};
	page.els.cards = {
		type: "Stack",
		props: {},
		children: ["low", "high", "middle"],
		repeat: {
			query: "rows",
			where: [{ f: "score", op: "gte", at: "/ui/min" }],
		},
		visible: { $state: "/ui/min", gt: 5 },
	};
	const score = "/data/rows/row/score";
	page.els.low = {
		type: "Text",
		props: { text: { $state: "/data/rows/row/words" } },
		visible: { $state: score, lte: 5 },
	};
	page.els.high = {
		type: "Text",
		props: { text: "Over ten" },
		visible: { $state: score, gt: 10 },
	};
	page.els.middle = {
		type: "Text",
		props: { text: { $state: "/data/rows/row/mood" } },
		visible: { $state: score, gt: 6 },
	};
	const limited = structuredClone(next);
	limited.pages[0]!.els.minimum!.props.max = 5;
	expect(sharedView(limited).def.queries.rows).toBeUndefined();
	expect((await draw(live, limited)).disclosure).toBeUndefined();
	const shared = sharedView(next);
	expect(shared.def.pages[0]?.els.cards?.children).toEqual(["middle"]);
	expect(shared.def.queries.rows).not.toHaveProperty("all");
	const turn = told(await draw(live, next));
	expect(turn.also.disclosures).toBe(1);
	const first = turn.also.here[0];
	for (const name of ["Ann", "Diary", "Score", "Mood"])
		expect(first).toContain(name);
	for (const hidden of ["Words", "Over ten"])
		expect(first).not.toContain(hidden);
	const alone = turn.also.here.filter((line) =>
		line.includes("Seen by you alone"),
	);
	expect(alone.join().match(/Over ten/g)).toHaveLength(1);
});

test("adding rows behind a count names every new field, including names before a rename", async () => {
	const live = before(),
		next = before();
	added(next, { from: "diary", pick: "rows", limit: 50 });
	next.kinds[1]!.name = "Garden";
	next.kinds[1]!.fields[1]!.name = "Plant";
	const plan = await draw(live, next);
	const first = lines(plan)[0]!;
	for (const word of [
		"Ann",
		"Ben",
		"Diary",
		"Garden",
		"Mood",
		"Words",
		"Plant",
		"Score",
		"more records",
	])
		expect(first).toContain(word);
	expect(first).not.toMatch(/50|newest first|oldest first/);
	expect(first).not.toContain("Watering days");
	expect(lines(plan, [])).toEqual(plan.also.here);
	expect(lines(plan, []).join()).toContain("Words");
	expect(lines(plan, ["Eve"])[0]).toContain("Eve");
});

test("a ready text binds an extra last record, not the model's alias", async () => {
	const live = before();
	live.queries.w = { from: "water", pick: "last" };
	const page = live.pages[0]!;
	page.els.words = {
		type: "Text",
		props: { text: { $template: "Last: ${/data/w/text}" } },
	};
	page.side.push("words");
	const next = structuredClone(live);
	next.queries.x = { from: "diary", pick: "last", name: "Garden" };
	next.pages[0]!.els.words!.props.text = {
		$template: "Last: ${/data/w/text} ${/data/x/text}",
	};
	const plan = await draw(live, next);
	for (const words of [lines(plan)[0]!, lines(plan, []).join()]) {
		expect(words).toContain("Diary");
		expect(words).toContain("Mood");
	}
	expect(lines(plan)[0]).not.toContain("Words");
});

for (const [name, from, to, want] of [
	[
		"limit",
		{ pick: "rows", limit: 1 },
		{ pick: "rows", limit: 50 },
		"more records",
	],
	["days", { pick: "rows", days: 1 }, { pick: "rows" }, "all dates"],
	["last", { pick: "last" }, { pick: "rows" }, "records"],
	[
		"filter",
		{ pick: "rows", all: [{ f: "mood", op: "eq", v: "ok" }] },
		{ pick: "rows" },
		"Mood",
	],
] as const)
	test(`the ${name} restriction goes, including on a page not drawn`, async () => {
		const live = before();
		live.pages.push({
			id: "other",
			name: "Other",
			main: ["side"],
			side: [],
			els: {
				side: {
					type: "Table",
					props: { queries: ["other"], columns: ["when", "text"] },
				},
			},
		});
		live.queries.other = { from: "diary", ...structuredClone(from) } as Query;
		if (from.pick === "last") {
			live.pages[1]!.els.side = {
				type: "Text",
				props: { text: { $state: "/data/other/text" } },
			};
		}
		const next = structuredClone(live);
		next.pages[1]!.els.side = {
			type: "Table",
			props: { queries: ["other"], columns: ["when", "text"] },
		};
		next.queries.other = { from: "diary", ...to };
		next.pages[0]!.els.hello = { type: "Text", props: { text: "Hi" } };
		next.pages[0]!.main.push("hello");
		const plan = await draw(live, next);
		const shared = lines(plan)[0]!;
		for (const word of ["Ann", "Diary", want]) expect(shared).toContain(word);
		expect(shared).not.toMatch(/50|newest first|oldest first/);
		const own = lines(plan, []).join();
		expect(own).toContain("On “Other”");
		expect(own).toContain(
			name === "last"
				? "Another kind of part"
				: "Going by other records or numbers",
		);
		expect(own).not.toMatch(/50|newest first|oldest first/);
	});

test("no new disclosure for fewer rows or another name for the same reading", async () => {
	const live = before();
	added(live, { from: "diary", pick: "rows", limit: 50 });
	for (const limit of [1, 50]) {
		const next = structuredClone(live);
		next.queries.extra!.limit = limit;
		next.queries.extra!.name = "Pots";
		const plan = await draw(live, next);
		expect(lines(plan)).toEqual(lines(plan, []));
	}
});

test("a last value already sent for every row is not more", async () => {
	const live = before(),
		next = before();
	added(live, { from: "diary", pick: "rows", limit: 8 });
	added(next, { from: "diary", pick: "last" });
	const plan = await draw(live, next);
	expect(lines(plan)).toEqual(lines(plan, []));
});

test("one sentence names the source, series, measure and the kind behind an onDays condition", async () => {
	const live = before(),
		next = before();
	added(next, {
		from: "source:watch.sleep",
		pick: "avg",
		of: "value",
		onDays: { from: "diary", all: [{ f: "score", op: "gt", v: 3 }] },
	});
	const source = healthHost.sources!.watch!;
	const plan = await draw(live, next);
	for (const line of [lines(plan)[0], lines(plan, []).join()]) {
		for (const word of [
			source.name,
			source.series.sleep!.name,
			"average",
			"Diary",
			"Score",
		])
			expect(line).toContain(word);
	}
});

test("a longer range offered by a chart widens the same query for a custom part", async () => {
	const live = before();
	added(live, { from: "diary", pick: "rows", of: "score", days: 7 });
	const page = live.pages[0]!;
	page.els.chart = {
		type: "Chart",
		props: { form: "line", query: "extra", ranges: [7, 14] },
	};
	page.side.push("chart");
	const next = structuredClone(live);
	next.pages[0]!.els.chart!.props.ranges = [7, 14, 90];
	const first = lines(await draw(live, next))[0];
	for (const word of ["Ann", "Diary", "90", "Words"])
		expect(first).toContain(word);
});

for (const pick of [
	"avg",
	"sum",
	"count",
	"min",
	"max",
	"last",
	"rows",
] as const)
	test(`a shorter window can send a different ${pick} on the page not drawn`, async () => {
		const live = before();
		live.queries.other = {
			from: "diary",
			pick,
			...(pick !== "count" && { of: "score" }),
			...(pick !== "last" && pick !== "rows" && { days: 366 }),
		};
		live.pages.push({
			id: "other",
			name: "Other",
			main: ["measure"],
			side: [],
			els: {
				measure:
					pick === "rows"
						? {
								type: "Table",
								props: { queries: ["other"], columns: ["when", "score"] },
							}
						: { type: "Numbers", props: { lead: "other", rest: ["entries"] } },
			},
		});
		const next = structuredClone(live);
		next.queries.other!.days = 1;
		next.pages[0]!.els.hello = { type: "Text", props: { text: "Hi" } };
		next.pages[0]!.main.push("hello");
		const first = lines(await draw(live, next))[0] ?? "";
		expect(first).toMatch(/Ann.*Diary/);
		if (pick !== "count") expect(first).toContain("Score");
	});

test("presentation order alone sends the same rows even with a limit", async () => {
	const live = before(),
		next = before();
	for (const def of [live, next])
		added(def, { from: "diary", pick: "rows", limit: 5 });
	next.queries.extra!.order = "old";
	const plan = await draw(live, next);
	expect(lines(plan)).toEqual(lines(plan, []));
});

test("a schedule and new readings both reach the named readers", async () => {
	const live = before(),
		next = before();
	next.pages[0]!.els.work = { type: "Schedule", props: { schedule: "weekly" } };
	next.pages[0]!.main.push("work");
	next.queries.waters!.limit = 100;
	const turn = told(await draw(live, next));
	expect(turn.seenBy.people).toEqual(["Ann", "Ben"]);
	expect(turn.also.here.join()).toContain("Every week");
});
test("a dated count and undated rows of the same kind have separate disclosures", async () => {
	const live = before(),
		next = before();
	next.queries.waters!.limit = 100;
	added(next, { from: "diary", pick: "rows" });
	next.queries.entries!.days = 7;
	const turn = told(await draw(live, next));
	expect(turn.also).toMatchObject({ disclosures: 3 });
	const first = turn.also.here.slice(0, 3);
	expect(first.every((line) => line.includes("Ann"))).toBe(true);
	const diary = first.filter((line) => line.includes("Diary"));
	expect(diary).toHaveLength(2);
	expect(diary.find((line) => line.includes("count"))).toContain("7 days back");
	expect(diary.find((line) => line.includes("Words"))).toContain("all dates");
});

test("seed 699: every newly sent record or value has its kind in the first sentence", async () => {
	let seed = 699;
	const random = (n: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return (seed >>> 8) % n;
	};
	const rounds = Number(process.env.SPACE_DISCLOSURE_ROUNDS ?? 60);
	let wider = 0,
		extra = 0,
		missed = 0;
	for (let round = 0; round < rounds; round++) {
		const future = random(3);
		const pick = (
			["rows", "rows", "avg", "sum", "count", "max", "min", "last"] as const
		)[random(8)]!;
		const records = Array.from({ length: 8 }, (_, i) => ({
			id: `r${round}_${i}`,
			version: 1,
			at: `day${i}`,
			when: `day${i}`,
			vals: {
				words: `w${random(10000)}`,
				mood: `m${random(10000)}`,
				score: random(20),
			},
		}));
		const make = () => {
			const def = before(),
				page = def.pages[0]!;
			def.queries.entries!.from = "water";
			def.queries.private_rows = {
				from: "diary",
				pick,
				...(pick === "rows"
					? { limit: 1 + random(8), order: random(2) ? "old" : "new" }
					: pick !== "count" && { of: "score" }),
				...(random(2) && { days: 1 + random(7) }),
				...(random(2) && {
					all: [{ f: "score", op: "gte" as const, v: random(18) }],
				}),
			};
			page.els.notes =
				pick !== "rows"
					? {
							type: "Numbers",
							props: { lead: "private_rows", rest: ["entries"] },
						}
					: {
							type: "Table",
							props: {
								queries: ["private_rows"],
								columns: [
									"when",
									["words", "mood", "score", "text"][random(4)],
								],
							},
							...(random(4) === 0 && {
								visible: { $state: "/me/owner", eq: true },
							}),
						};
			page.side.push("notes");
			if (random(3) === 0)
				page.els.plan!.props.reads = ["waters", "entries", "private_rows"];
			return def;
		};
		const values = (def: SpaceDef) => {
			const view = sharedView(def),
				q = def.queries.private_rows!;
			const rows = records
				.filter(
					(r, i) =>
						(!q.days || (i >= future && i < q.days + future)) &&
						(q.all ?? []).every((c) => holds(c, r.vals)),
				)
				.slice(0, q.limit)
				.map((r) => rowOf(def.kinds[1]!, q, r));
			if (q.pick !== "rows") {
				const numbers = rows.map((r) => r.value!);
				const sum = numbers.reduce((a, b) => a + b, 0);
				const value =
					q.pick === "count"
						? rows.length
						: q.pick === "sum"
							? sum
							: !rows.length
								? null
								: q.pick === "last"
									? numbers[0]!
									: q.pick === "avg"
										? sum / rows.length
										: q.pick === "min"
											? Math.min(...numbers)
											: Math.max(...numbers);
				const got = view.tell("private_rows", {
					name: "",
					value,
					text: String(value),
					at: rows[0]?.at ?? null,
					when: rows[0]?.when ?? "",
					rows: [],
				});
				return [`${pick}:${got.value}:${got.at}`];
			}
			return view
				.tell("private_rows", rowsAnswer({ name: "" }, q, rows))
				.rows.flatMap((row) => [
					row.id,
					...Object.entries({
						...row.vals,
						...(row.text && { text: row.text }),
						...(row.value !== null && { value: row.value }),
					}).map(([k, v]) => `${row.id}:${k}:${v}`),
				]);
		};
		const live = make(),
			next = make();
		next.pages[0]!.els.hello = { type: "Text", props: { text: "Hi" } };
		next.pages[0]!.main.push("hello");
		const old = new Set(values(live));
		const changed = values(next).some((value) => !old.has(value));
		const first = lines(await draw(live, next))[0] ?? "";
		const says = /Ann.*Diary/.test(first);
		if (changed) {
			wider++;
			if (!says) missed++;
		} else if (says) extra++;
	}
	if (rounds > 60) console.log({ rounds, wider, missed, extra });
	expect(missed).toBe(0);
	expect(wider).toBeGreaterThan(0);
});
