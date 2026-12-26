import { expect, test } from "bun:test";
import { scaleOf } from "../../web/space/parts/chart-scale.ts";
import { message } from "../features.ts";
import { world as builderWorld } from "../testing/builder-told.ts";
import { comparedWith } from "./builder/disclosure.ts";
import { draw } from "./builder/draw.ts";
import { drawingState } from "./builder/draw-samples.ts";
import { instructionsFor } from "./builder/instructions.ts";
import { OnPage } from "./builder/on-page.ts";
import { checkAnswers } from "./check/samples.ts";
import { coverOf } from "./cover.ts";
import { checkDef } from "./definition.ts";
import { sampleState } from "./sample.ts";
import { sharedView } from "./shared-view.ts";
import type { El, Query, SpaceDef } from "./types.ts";

const world = { schedules: [], sources: {} };
const say = (s: string) => s;
const chart: El = { type: "Chart", props: { form: "bars", query: "week" } };
const numbers: El = { type: "Numbers", props: { lead: "week", rest: [] } };
const daily: Query = {
	from: "drink",
	pick: "rows",
	of: "ml",
	daily: "sum",
	days: 7,
};
function page(
	query: Query = daily,
	els: Record<string, El> = { chart },
): SpaceDef {
	return {
		v: 1,
		kinds: [
			{
				id: "drink",
				name: "Drink",
				show: "{note}",
				fields: [
					{ id: "ml", name: "Volume", type: "number", unit: "ml", max: 500 },
					{ id: "cost", name: "Price", type: "number" },
					{ id: "note", name: "Note", type: "text" },
					{ id: "paid", name: "Paid", type: "check" },
				],
			},
		],
		queries: { week: query },
		pages: [
			{ id: "home", name: "Home", main: Object.keys(els), side: [], els },
		],
	};
}
const checked = (def: SpaceDef) => checkDef(def, undefined, { runner: true });
const records = () =>
	[
		[31, 20],
		[31, 400],
		[31, 280],
		[29, 15],
		[20, 30],
	].map(([day, ml], index) => ({
		kind: "drink",
		id: `${index}`,
		at: `2026-01-${day}T0${5 - index}:00:00Z`,
		vals: { ml: ml!, cost: 1, note: "secret" },
	}));

test("one checked query supplies today's number, a chart and a read-only custom series", () => {
	const def = page(daily, {
		chart,
		numbers,
		box: {
			type: "Custom",
			props: {
				title: "Cup",
				code: "a".repeat(64),
				reads: ["week"],
				height: 180,
			},
		},
	});
	expect(checked(def)).toEqual({ ok: true, def });
	const answer = checkAnswers(def, { records }).week!;
	expect(answer).toMatchObject({
		value: 700,
		text: "700",
		unit: "ml",
		at: "2026-01-31",
	});
	expect(answer.rows.map((row) => row.value)).toEqual([700, 0, 15, 0, 0, 0, 0]);
	const view = sharedView(def);
	expect(view.def.queries.week).toMatchObject({ daily: "sum" });
	expect(view.def.kinds).toEqual([]);
	expect(view.tell("week", answer)).toEqual(answer);
	expect(JSON.stringify(answer)).not.toMatch(/secret|cost|paid/);
	expect(
		draw({ def, notes: [], show: "home", name: "Water", world, say }).svg,
	).not.toMatch(/NaN|Infinity/);
});

test("a day's filters constrain records, not the sum or its reach", () => {
	const def = page(
		{ ...daily, limit: 7, all: [{ f: "ml", op: "lte", v: 400 }] },
		{
			stack: {
				type: "Stack",
				props: {},
				children: ["high"],
				repeat: { query: "week" },
			},
			high: {
				type: "Text",
				props: { text: { $state: "/data/week/row/text" } },
				visible: { $state: "/data/week/row/value", gt: 500 },
			},
		},
	);
	def.pages[0]!.main = ["stack"];
	expect(sharedView(def).def.pages[0]?.els.high).toBeDefined();
	expect(checked(def)).toEqual({ ok: true, def });
	expect(sharedView(def).def.queries.week).not.toHaveProperty("all");
});

test("the check requires a dated, read-only, single-number series from records", () => {
	const { days: _, of: _of, ...base } = daily;
	for (const query of [
		base,
		{ ...base, of: "ml" },
		{ ...daily, daily: "count" },
		{ ...daily, pick: "sum" },
		{ ...daily, of: "note" },
		{ ...daily, daily: "rows" },
	])
		expect(
			checkDef({ ...page(), queries: { week: query } }, undefined, {
				runner: true,
			}).ok,
		).toBe(false);
	const source = checked(
		page({ ...daily, from: "source:watch.water", of: "value" }),
	);
	expect(!source.ok && source.faults[0]?.say).toMatch(/source.*already/i);
	expect(
		checked(
			page(daily, {
				line: {
					type: "List",
					props: { query: "week", text: "note", check: "paid" },
				},
			}),
		).ok,
	).toBe(false);
	expect(
		checked(
			page(daily, {
				pair: { type: "Chart", props: { form: "pair", query: "week" } },
			}),
		).ok,
	).toBe(false);
	const count = page({ ...base, days: 7, daily: "count" });
	count.kinds[0]!.fields.splice(0, 2);
	expect(checked(count).ok).toBe(true);
	expect(
		checkAnswers(page({ ...base, days: 7, daily: "count" }), { records }).week,
	).not.toHaveProperty("unit");
});

test("daily averages leave a gap, not a zero or two neighbouring dates", () => {
	const answer = checkAnswers(page({ ...daily, daily: "avg", days: 3 }), {
		records,
	}).week!;
	const plot = scaleOf({ form: "line" }, answer, undefined, true);
	expect(plot?.points.map((p) => p.values)).toEqual([[15], [], [700 / 3]]);
	expect(answer.rows[1]?.text).toBe("—");
});

test("the drawing never connects the readings on opposite sides of a missing day", () => {
	const def = page(
		{ ...daily, daily: "avg", days: 3 },
		{ chart: { type: "Chart", props: { form: "line", query: "week" } } },
	);
	const state = sampleState(def, { records });
	const { svg } = draw({
		def,
		state,
		notes: [],
		show: "home",
		name: "Water",
		world,
		say,
	});
	expect(svg).not.toMatch(/<polyline points="[^"]+ [^"]+" class="ln"/);
	expect(svg.match(/<circle /g)).toHaveLength(2);
});

test("disclosure separates daily fields, measures, filters, limits, raw records and longer windows", () => {
	const raw: Query = { from: "drink", of: "ml", pick: "rows", days: 7 };
	const changed = (was: Query, now: Query) =>
		comparedWith(page(was), world, say)(page(now))?.what;
	const added = changed(raw, daily);
	expect(String(added)).toMatch(/Volume.*daily sum.*7 days/);
	expect(String(added)).not.toContain("Note");
	expect(changed(daily, raw)).toBeDefined();
	expect(changed(daily, daily)).toBeUndefined();
	expect(changed(daily, { ...daily, days: 4 })).toBeUndefined();
	expect(changed(daily, { ...daily, days: 14 })).toBeDefined();
	expect(changed(daily, { ...daily, daily: "avg" })).toBeDefined();
	expect(changed(daily, { ...daily, of: "cost" })).toBeDefined();
	expect(changed({ ...daily, limit: 3 }, daily)).toBeDefined();
	expect(changed(daily, { ...daily, limit: 3 })).toBeUndefined();
	expect(
		String(
			changed(daily, { ...daily, all: [{ f: "paid", op: "eq", v: true }] }),
		),
	).toContain("Paid");
});

test("a daily number without a first record leaves the cover empty", async () => {
	const def = page(daily, { numbers, chart });
	const cover = await coverOf(
		def,
		async (query) => sampleState(page(query), { empty: true }).data.week!,
	);
	expect(cover?.lead?.when).toBe("");
	expect(cover?.bars).toEqual([]);
});

test("a date alone can reveal that a daily query has had a first entry", () => {
	const fixed = page(daily, {
		label: { type: "Text", props: { text: "Date" } },
	});
	const date = page(daily, {
		label: { type: "Text", props: { text: { $state: "/data/week/when" } } },
	});
	const label = (empty: boolean) =>
		sharedView(date).tell("week", sampleState(date, { empty }).data.week!).when;
	expect(label(true)).toBe("");
	expect(label(false)).not.toBe("");
	expect(comparedWith(fixed, world, say)(date)?.what).toBeDefined();
});

test("a daily goal does not change the sample size of a single entry", () => {
	const def = page(daily, {
		chart: { ...chart, props: { ...chart.props, goal: 2000 } },
	});
	def.queries.raw = { from: "drink", pick: "rows" };
	const plain = structuredClone(def);
	delete plain.pages[0]!.els.chart!.props.goal;
	expect(drawingState(def, world).data.raw).toEqual(
		drawingState(plain, world).data.raw,
	);
});

for (const locale of ["en", "zh-TW"]) {
	const say = (key: string) => message({ locale }, key);
	const today = say("today only");
	const history = say("up to {count} days back").replace("{count}", "30");
	const query = { ...daily, days: 30 };
	const before = page({ from: "drink", pick: "count" }, { numbers });
	const lead = page(query, { numbers });
	const changes = (def: SpaceDef, live: SpaceDef) =>
		new OnPage(
			{
				def,
				name: "Mine",
				cloth: "pine",
				show: "home",
				base: { def: live, name: "Mine", cloth: "pine" },
				state: sampleState(def),
				world: builderWorld,
				say,
			},
			def.pages[0]!,
			live.pages[0],
			[],
		)
			.told(new Set())
			.join();
	test(`${locale}: daily answers shown as one number disclose only today, adding history is new`, () => {
		for (const def of [
			lead,
			page(query, {
				words: { type: "Text", props: { text: { $state: "/data/week/text" } } },
			}),
		]) {
			const words = String(comparedWith(before, world, say)(def)?.what);
			expect(words).toContain(today);
			expect(words).not.toContain(history);
			if (locale === "zh-TW") expect(today).toMatch(/\p{Script=Han}/u);
		}
		const added = comparedWith(
			lead,
			world,
			say,
		)(page(query, { numbers, chart }));
		expect(String(added?.what)).toContain(history);
		expect(String(added?.what)).not.toContain(today);
	});
	test(`${locale}: the owner's changes never promise a window for today's number`, () => {
		expect(changes(lead, before)).toContain(today);
		expect(changes(lead, page(daily, { numbers }))).not.toContain("30");
		expect(changes(page(query), page())).toContain("30");
	});
}

test("the Builder distinguishes a number per day from one mark per entry", () => {
	for (const phrase of [
		"each day",
		"a day",
		"daily",
		"per day",
		'"daily":"sum"',
	])
		expect(instructionsFor(false)).toContain(phrase);
});
