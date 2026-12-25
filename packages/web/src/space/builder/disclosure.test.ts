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
const lines = (plan: Planned, people = ["Ann", "Ben"]) => {
	const turn = toldTurn(
		{
			id: "p",
			space: "s",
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
	return turn.also.here;
};
const added = (def: SpaceDef, query: Query) => {
	def.queries.extra = { name: "Watering days", ...query };
	def.pages[0]!.els.plan!.props.reads = ["waters", "entries", "extra"];
};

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
		"50",
	])
		expect(first).toContain(word);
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
	["limit", { pick: "rows", limit: 1 }, { pick: "rows", limit: 50 }, "50"],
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
		for (const words of [lines(plan)[0]!, lines(plan, []).join()]) {
			expect(words).toContain("Diary");
			expect(words).toContain(want);
		}
		expect(lines(plan)[0]).toContain("Ann");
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

test("seed 699: every newly sent record or value has its kind in the first sentence", async () => {
	let seed = 699;
	const random = (n: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return (seed >>> 8) % n;
	};
	const rounds = Number(process.env.SPACE_DISCLOSURE_ROUNDS ?? 60);
	let wider = 0;
	for (let round = 0; round < rounds; round++) {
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
			def.queries.private_rows = {
				from: "diary",
				pick: "rows",
				limit: 1 + random(8),
				...(random(2) && { days: 1 + random(7) }),
				...(random(2) && {
					all: [{ f: "score", op: "gte" as const, v: random(18) }],
				}),
			};
			page.els.notes = {
				type: "Table",
				props: {
					queries: ["private_rows"],
					columns: ["when", ["words", "mood", "score", "text"][random(4)]],
				},
				...(random(4) === 0 && { visible: { $state: "/me/owner", eq: true } }),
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
						i < (q.days ?? 8) && (q.all ?? []).every((c) => holds(c, r.vals)),
				)
				.slice(0, q.limit)
				.map((r) => rowOf(def.kinds[1]!, q, r));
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
		const old = new Set(values(live));
		if (!values(next).some((value) => !old.has(value))) continue;
		wider++;
		const first = lines(await draw(live, next))[0] ?? "";
		expect({ round, first }).toMatchObject({
			first: expect.stringMatching(/Ann.*Diary/),
		});
	}
	expect(wider).toBeGreaterThan(0);
});
