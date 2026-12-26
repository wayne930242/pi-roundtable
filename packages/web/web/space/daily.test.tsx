import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { dayOf, daysBefore, whenOf } from "../../src/space/clock.ts";
import { checkDef } from "../../src/space/definition.ts";
import { healthHost } from "../../src/space/example/health.ts";
import { sampleAnswers } from "../../src/space/sample.ts";
import { sharedView } from "../../src/space/shared-view.ts";
import type { El, Query, SpaceDef } from "../../src/space/types.ts";
import { loadBuiltInMessages, translate } from "../lib/messages.ts";
import { spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());
const day = dayOf(new Date().toISOString(), "UTC");
const daily: Query = {
	from: "drink",
	pick: "rows",
	daily: "sum",
	of: "ml",
	days: 3,
};
const chart: El = { type: "Chart", props: { form: "bars", query: "week" } };
const numbers: El = { type: "Numbers", props: { lead: "week", rest: [] } };
const table = (...queries: string[]): El => ({
	type: "Table",
	props: { queries, columns: ["when", "text"] },
});
function page(queries: SpaceDef["queries"], els: Record<string, El>): SpaceDef {
	const def: SpaceDef = {
		v: 1,
		kinds: [
			{
				id: "drink",
				name: "Drink",
				show: "{ml}",
				fields: [
					{ id: "ml", name: "Volume", type: "number", unit: "ml" },
					{ id: "cost", name: "Price", type: "number" },
				],
			},
		],
		queries,
		pages: [
			{ id: "home", name: "Home", main: Object.keys(els), side: [], els },
		],
	};
	expect(checkDef(def, undefined, healthHost)).toEqual({ ok: true, def });
	return def;
}
const values = () =>
	[...f.page.container.querySelectorAll("tbody td[data-column=text]")].map(
		(cell) => cell.textContent,
	);
async function show(def: SpaceDef, date = day, empty = false) {
	const server = spaceServer([{ def, empty }]);
	server.until = new Date(`${date}T12:00:00Z`);
	if (!empty)
		server.space().records = (
			[
				[0, 300, 2],
				[0, 250, 2],
				[0, 150, 1],
				[2, 15, 6],
			] as const
		).map(([back, ml, cost], i) => ({
			kind: "drink",
			id: uuid(50 + i),
			version: 1,
			at: `${daysBefore(date, back)}T0${5 - i}:00:00Z`,
			vals: { ml, cost },
		}));
	await f.open(server);
	await f.show();
}

test("Numbers, Chart and Table share today's total for all three entries", async () => {
	await show(page({ week: daily }, { numbers, chart, table: table("week") }));
	expect(f.find(".space-lead")?.textContent).toContain("700 ml");
	expect(f.find(".space-when")).toBeNull();
	expect(f.find(".space-read")?.textContent).toContain("Today 700 ml");
	expect(f.page.container.querySelectorAll(".space-bars i")).toHaveLength(3);
	expect(values()).toEqual(["700", "0", "15"]);
	expect(f.find("tbody button")).toBeNull();
});

test("an old daily number states its day instead of looking current", async () => {
	const yesterday = daysBefore(day, 1);
	await show(page({ week: daily }, { numbers, chart }), yesterday);
	expect(f.find(".space-when")?.textContent).toBe(whenOf(yesterday, "UTC"));
});

test("All keeps both daily readings of every date", async () => {
	await show(
		page(
			{ week: daily, cost: { ...daily, of: "cost" } },
			{ table: table("week", "cost") },
		),
	);
	expect(values()).toEqual(["700", "5", "0", "0", "15", "6"]);
});

test("All keeps both source readings of every date", async () => {
	await show(
		page(
			{
				a: { from: "source:watch.sleep", pick: "rows", days: 3 },
				b: { from: "source:watch.hrv", pick: "rows", days: 3 },
			},
			{ table: table("a", "b") },
		),
	);
	expect(values()).toHaveLength(6);
});

test("a daily table before the first entry is empty, not a column of dashes", async () => {
	const def = page({ week: daily }, { table: table("week") });
	const view = sharedView(def);
	const server = spaceServer([{ def: view.def, more: { by: "Ann" } }]);
	let empty = true;
	server.more = (_, [, what]) => {
		if (what !== "data") return;
		const answer = sampleAnswers(def, { empty }).week!;
		return Response.json({
			version: 1,
			rev: 1,
			failed: [],
			sources: {},
			answers: { week: view.tell("week", answer) },
		});
	};
	await f.open(server);
	await f.show();
	expect(values()).toEqual([]);
	expect(f.text()).toContain(
		"Nothing recorded yet. The first one will show here.",
	);
	// A shared text column keeps its numbers even when the raw values are withheld.
	empty = false;
	await f.page.act(async () => {
		await f.book.space(uuid(1)).load();
	});
	expect(values()).toHaveLength(3);
});

for (const locale of [undefined, "zh-TW"] as const) {
	test(`a reader sees no source id, name or state in an empty chart (${locale ?? "en"})`, async () => {
		try {
			await loadBuiltInMessages(locale);
			const def = page(
				{ week: { from: "source:watch.sleep", pick: "rows", days: 3 } },
				{ chart },
			);
			const server = spaceServer([
				{ def: sharedView(def).def, more: { by: "Ann" } },
			]);
			server.more = (_, [, what]) =>
				what === "data"
					? Response.json({
							version: 1,
							rev: 1,
							failed: [],
							sources: {},
							answers: sampleAnswers(def, { empty: true }),
						})
					: undefined;
			await f.open(server);
			await f.show();
			const text = f.find(".space-plot-none")?.textContent;
			expect(text).toBe(translate("No numbers yet"));
			expect(text).not.toMatch(/watch/i);
			if (locale) expect(text).toMatch(/\p{Script=Han}/u);
		} finally {
			await loadBuiltInMessages(undefined);
		}
	});
}
