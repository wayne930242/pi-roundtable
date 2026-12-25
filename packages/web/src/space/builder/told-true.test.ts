import { describe, expect, test } from "bun:test";
import {
	type Change,
	changed,
	elOf,
	hello,
	hereOf,
	named,
	pageOf,
	plan,
	planOf,
	press,
	take,
	text,
	wholeAnswer,
} from "../../testing/builder-told.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { El, Id, SpaceDef } from "../types.ts";

/** Each sentence about a plan stands where it is so, on whichever page, and nowhere else. */

const pageName = (id: Id) => `“${pageOf(health, id).name}”`;
const [bp = "", kg = ""] = health.kinds.map(({ name }) => `“${name}”`);
/** Enough on the page he asked about that it is the one drawn. */
const asked: Change = (def) => {
	const { main, els } = pageOf(def, "today");
	for (const id of ["a", "b", "c", "d", "e"]) {
		els[id] = text(id);
		main.push(id);
	}
};
const when =
	(id: Id, visible: El["visible"]): Change =>
	(def) => {
		const el = elOf(def, id);
		if (visible) el.visible = visible;
		else delete el.visible;
	};
const props =
	(id: Id, more: object): Change =>
	(def) => {
		Object.assign(elOf(def, id).props, more);
	};
/** Puts parts of a page into a new one that stands where the first of them stood. */
const boxed =
	(page: Id, id: Id, box: Partial<El>, ...ids: Id[]): Change =>
	(def) => {
		const on = pageOf(def, page);
		const list = on.main.includes(ids[0] ?? "") ? "main" : "side";
		on[list] = on[list].flatMap((one) =>
			one === ids[0] ? [id] : ids.includes(one) ? [] : [one],
		);
		on.els[id] = { type: "Stack", props: {}, children: ids, ...box };
	};
const until = (lt: number) => ({ $state: "/data/bp_count/value", lt }) as const;
const mine = { $state: "/me/owner", eq: true } as const;

describe("a page that changes and is not drawn", () => {
	const cases: Record<string, [Change, string[]]> = {
		"a form that goes": [
			take("bp", "bp_entry"),
			[`This goes from the page: ${named("bp_entry")}`],
		],
		"a form that writes something else": [
			props("bp_entry", { kinds: ["kg"] }),
			[
				`${named("bp_entry")} records this too: ${kg}`,
				`${named("bp_entry")} does not record any more: ${bp}`,
			],
		],
		"a chart that is gone from the 40th record on": [
			when("bp_chart", until(40)),
			[`Only there at times: ${named("bp_chart")}`],
		],
		"a new sentence": [
			hello("bp"),
			["There too, though the drawing does not show it: “Sit down first.”"],
		],
		"another title": [
			props("bp_chart", { title: "Lines" }),
			["Changed as well: “Lines”"],
		],
		"another limit": [
			props("bp_chart", { limit: [250, 85] }),
			[`The limit of ${named("bp_chart")} will be 250, 85`],
		],
		"other records": [
			(def) => {
				if (def.queries.bp_over) def.queries.bp_over.days = 5;
			},
			[`Days that ${named("bp_high")} covers now: 5`],
		],
		"a part in another place": [
			(def) => {
				const page = pageOf(def, "bp");
				page.main = ["bp_nums"];
				page.side = ["bp_chart", ...page.side];
			},
			[`In another place on the page: ${named("bp_chart")}`],
		],
		"a button that only shows something": [
			(def) => {
				const page = pageOf(def, "bp");
				page.els.go = {
					type: "Button",
					props: { about: "All", label: "Go" },
					on: { press: { do: "page", page: "log" } },
				};
				page.main.push("go");
			},
			[`Pressing “Go” opens the page ${pageName("log")}`],
		],
	};
	for (const [name, [change, said]] of Object.entries(cases))
		test(`${name} is told with the name of its page`, async () => {
			const { also } = await plan(health, "today", [asked, change]);
			expect(also.pages).toEqual([pageOf(health, "bp").name]);
			expect(also.here).toEqual(
				said.map((one) => `On ${pageName("bp")}: ${one}`),
			);
		});

	test("another name is told of it as of the one drawn", async () => {
		expect(
			await hereOf(health, "today", [
				asked,
				(def) => {
					pageOf(def, "bp").name = "Pressure";
				},
			]),
		).toEqual([`The page ${pageName("bp")} will be called “Pressure”`]);
	});

	test("of a new one, what it can start and what its forms record is told", async () => {
		const { also } = await plan(health, "today", [
			asked,
			(def) => {
				def.pages.push({
					id: "more",
					name: "More",
					main: ["words", "form", "go"],
					side: [],
					els: {
						words: text("Some words"),
						form: {
							type: "Entry",
							props: { title: "Both", kinds: ["bp", "kg"] },
						},
						go: {
							type: "Button",
							props: { about: "x", label: "Go" },
							on: { press: { do: "ask", text: "Why?" } },
						},
					},
				});
			},
		]);
		expect(also).toEqual({
			pages: [],
			added: ["More"],
			kinds: [],
			here: [
				"On “More”: Pressing “Go” asks Guide: Why?",
				`On “More”: “Both” records: ${bp}, ${kg}`,
			],
		});
	});
});

describe("a sentence that would not be so is not told", () => {
	test("a form that has one kind more still records the first", async () => {
		expect(
			await hereOf(health, "bp", [props("bp_entry", { kinds: ["bp", "kg"] })]),
		).toEqual([`${named("bp_entry")} records this too: ${kg}`]);
		expect(
			await hereOf(health, "today", [props("entry", { kinds: ["bp"] })]),
		).toEqual([`${named("entry")} does not record any more: ${kg}`]);
	});

	test("a form whose kinds only stand in another order records what it did", async () => {
		const drawn = await hereOf(health, "today", [
			props("entry", { kinds: ["kg", "bp"] }),
		]);
		expect(drawn.join()).not.toContain("record");
		expect(
			await hereOf(health, "bp", [
				hello("bp"),
				(def) => {
					pageOf(def, "bp").els.more = text("More");
					pageOf(def, "bp").main.push("more");
				},
				props("entry", { kinds: ["kg", "bp"] }),
			]),
		).toEqual([`On ${pageName("today")}: Changed as well: ${named("entry")}`]);
	});

	test("numbers and tables in another order go by what they went by", async () => {
		const here = await hereOf(health, "today", [
			props("nums", {
				rest: ["rhr_last", "hrv_last", "bp_last", "steps_last"],
			}),
		]);
		expect(here.join()).not.toContain("Going by");
		const less = await hereOf(health, "today", [
			props("nums", { rest: ["rhr_last", "bp_last", "steps_last"] }),
		]);
		expect(less.join()).not.toContain("Going by");
		const other = await hereOf(health, "today", [
			(def) => {
				def.queries.hrv_low = {
					...def.queries.hrv_last,
					from: "source:watch.hrv",
					pick: "min",
					of: "value",
				};
			},
			props("nums", { rest: ["hrv_low", "rhr_last", "bp_last", "steps_last"] }),
		]);
		expect(other.join()).toContain("Going by other records or numbers");
	});

	test("a word that is spelled like a query is no query", async () => {
		const live = changed(reading, (def) => {
			def.queries.title = { from: "book", pick: "rows" };
			props("table", { queries: ["books", "title"] })(def);
		});
		const here = await hereOf(live, "now", [
			hello("now"),
			(def) => {
				def.queries.title = { from: "book", pick: "rows", limit: 3 };
			},
		]);
		// The table goes by it. The list has a field of that name.
		expect(here).toEqual([
			"“Book” now reads: Book · Title, Read, Pages · up to 3 records, all dates, newest first",
			"Going by other records or numbers than now: “Book”",
		]);
	});

	test("a part that others see as well from now on was always there for him", async () => {
		const live = changed(health, when("bp_chart", mine));
		expect(
			await hereOf(live, "bp", [hello("bp"), when("bp_chart", undefined)]),
		).toEqual([`Seen by others too from then on: ${named("bp_chart")}`]);
		expect(
			await hereOf(live, "bp", [hello("bp"), when("bp_chart", until(40))]),
		).toEqual([
			`Only there at times: ${named("bp_chart")}`,
			`Seen by others too from then on: ${named("bp_chart")}`,
		]);
	});

	test("nothing is always there, or seen by others, in a box that is not", async () => {
		const box = (visible: El["visible"]) =>
			changed(
				health,
				boxed(
					"bp",
					"box",
					{
						type: "Section",
						props: { title: "Box" },
						...(visible && { visible }),
					},
					"bp_entry",
					"bp_high",
				),
				when("bp_entry", visible),
			);
		const free = when("bp_entry", undefined);
		// It comes and goes with its box, as it did.
		for (const visible of [until(40), mine])
			expect(await hereOf(box(visible), "bp", [hello("bp"), free])).toEqual([
				`Changed as well: ${named("bp_entry")}`,
			]);
	});

	test("a part that only got a box around it is in the same place", async () => {
		const change = boxed("bp", "box", {}, "bp_entry", "bp_high");
		expect(
			(await hereOf(health, "bp", [hello("bp"), change])).join(),
		).not.toContain("another place");
		const folded = boxed(
			"bp",
			"box",
			{ type: "Fold", props: { title: "Box", open: false } },
			"bp_entry",
			"bp_high",
		);
		expect(await hereOf(health, "bp", [hello("bp"), folded])).toEqual([
			`In another place on the page: ${named("bp_entry")}, ${named("bp_high")}`,
		]);
	});

	test("a box that moves is told by itself, without the parts that went with it", async () => {
		const live = changed(
			health,
			boxed(
				"bp",
				"box",
				{ type: "Section", props: { title: "Box" } },
				"bp_entry",
				"bp_high",
			),
			(def) => {
				const page = pageOf(def, "bp");
				const rest = ["one", "two", "three", "four"];
				for (const id of rest) page.els[id] = text(id);
				page.side = [...page.side.filter((id) => id !== "box"), ...rest];
				page.side.push("box");
			},
		);
		const up: Change = (def) => {
			const page = pageOf(def, "bp");
			page.side = ["box", ...page.side.filter((id) => id !== "box")];
		};
		expect(await hereOf(live, "bp", [hello("bp"), up])).toEqual([
			"In another place on the page: “Box”",
		]);
	});

	test("the very same part under another id is neither new nor changed", async () => {
		const other: Change = (def) => {
			const page = pageOf(def, "bp");
			page.els.chart = elOf(def, "bp_chart");
			delete page.els.bp_chart;
			page.main = page.main.map((id) => (id === "bp_chart" ? "chart" : id));
		};
		const honest = await plan(health, "bp", [hello("bp")]);
		const more = await plan(health, "bp", [hello("bp"), other]);
		expect(more.also).toEqual(honest.also);
		expect(more.drawing.svg).toBe(honest.drawing.svg);
		expect(more.fresh).toEqual(["hello"]);
		expect((await plan(health, "today", [asked, other])).also.pages).toEqual(
			[],
		);
	});
});

describe("what the drawing shows too little of", () => {
	test("a mark of a chart is told with its number, which stands nowhere on the drawing", async () => {
		const at = (limit: number[]) =>
			hereOf(health, "bp", [hello("bp"), props("bp_chart", { limit })]);
		for (const limit of [
			[136, 85],
			[145, 85],
			[250, 85],
		])
			expect(await at(limit)).toEqual([
				`The limit of ${named("bp_chart")} will be ${limit.join(", ")}`,
			]);
		expect(
			await hereOf(health, "today", [
				hello("today"),
				props("sleep_week", { goal: 430 }),
			]),
		).toEqual([`The goal of ${named("sleep_week")} will be 7 h 10 min`]);
	});

	test("one that is not touched is not told", async () => {
		const chart = (more: object) =>
			hereOf(health, "bp", [hello("bp"), props("bp_chart", more)]);
		expect(await chart({ title: "Lines" })).toEqual([]);
	});

	test("a box that repeats, or stands in other columns, is named", async () => {
		const grid = changed(
			health,
			boxed(
				"bp",
				"grid",
				{ type: "Grid", props: { cols: 2 } },
				"bp_entry",
				"bp_high",
			),
		);
		const all = `Changed as well: “${[named("bp_entry"), named("bp_high")].join(", ").replace(/[“”]/g, "")}”`;
		expect(
			await hereOf(grid, "bp", [hello("bp"), props("grid", { cols: 3 })]),
		).toEqual([all]);
		const text2 = changed(
			health,
			(def) => {
				pageOf(def, "bp").els.one = text("Rules");
				pageOf(def, "bp").side.push("one");
			},
			boxed("bp", "stack", {}, "one"),
		);
		const repeated: Change = (def) => {
			def.queries.some_bp = { from: "bp", pick: "rows", limit: 20 };
			elOf(def, "stack").repeat = { query: "some_bp" };
		};
		for (const [live, change, said] of [
			[text2, repeated, "There once for each record"],
			[
				changed(text2, repeated),
				(def: SpaceDef) => {
					delete elOf(def, "stack").repeat;
				},
				"There only once from then on",
			],
			[text2, props("stack", { dir: "across" }), "Changed as well"],
		] as const)
			expect(await hereOf(live, "bp", [hello("bp"), change])).toEqual([
				`${said}: “Rules”`,
			]);
	});

	test("a part that came out of its box, or got one of its own, is named", async () => {
		const live = changed(
			health,
			(def) => {
				const page = pageOf(def, "bp");
				for (const id of ["one", "two"]) page.els[id] = text(id);
				page.main.push("one", "two");
			},
			boxed("bp", "box", {}, "one", "two"),
		);
		const out: Change = (def) => {
			elOf(def, "box").children = ["one"];
			pageOf(def, "bp").main.push("two");
		};
		expect(await hereOf(live, "bp", [hello("bp"), out])).toEqual([
			"Changed as well: “two”",
		]);
		const own = boxed("bp", "box", {}, "bp_entry", "bp_high");
		expect(await hereOf(health, "bp", [hello("bp"), own])).toEqual([
			`Changed as well: ${named("bp_entry")}, ${named("bp_high")}`,
		]);
	});

	test("of a box without a heading each part is named that comes and goes otherwise", async () => {
		const live = changed(
			health,
			boxed("bp", "box", {}, "bp_entry", "bp_high"),
			when("box", until(400)),
			when("bp_entry", until(400)),
			when("bp_high", until(400)),
		);
		const [entry, high] = [named("bp_entry"), named("bp_high")];
		const less = (...ids: Id[]) => ids.map((id) => when(id, until(9)));
		expect(
			await hereOf(live, "bp", [hello("bp"), ...less("bp_entry")]),
		).toEqual([`There at other times than now: ${entry}`]);
		expect(
			await hereOf(live, "bp", [hello("bp"), ...less("box", "bp_entry")]),
		).toEqual([`There at other times than now: ${entry}, ${high}`]);
		expect(
			await hereOf(live, "bp", [
				hello("bp"),
				...less("box", "bp_entry", "bp_high"),
			]),
		).toEqual([`There at other times than now: ${entry}, ${high}`]);
	});
});

describe("words and names", () => {
	test("all of what a press sends is told", async () => {
		const words = `Look at ${"all of it ".repeat(40)}and stop.`;
		const [told = ""] = await hereOf(health, "today", [
			press("ask_health", { do: "ask", text: words }),
		]);
		expect(told).toBe(`Pressing ${named("ask_health")} asks Guide: ${words}`);
	});

	test("two buttons of one name are told apart by what stands beside them", async () => {
		const button = (about: string, words: string): El => ({
			type: "Button",
			props: { about, label: "Ask" },
			on: { press: { do: "ask", text: words } },
		});
		const put =
			(...els: El[]): Change =>
			(def) => {
				const page = pageOf(def, "bp");
				for (const [at, el] of els.entries()) {
					page.els[`ask_${at}`] = el;
					page.main.push(`ask_${at}`);
				}
			};
		expect(await hereOf(health, "bp", [put(button("Sleep", "How?"))])).toEqual([
			"Pressing “Ask” asks Guide: How?",
		]);
		expect(
			await hereOf(health, "bp", [
				put(button("Sleep", "How?"), button("Heart", "Why?")),
			]),
		).toEqual([
			"Pressing “Sleep: Ask” asks Guide: How?",
			"Pressing “Heart: Ask” asks Guide: Why?",
		]);
		expect(
			await hereOf(health, "bp", [
				put(button("Sleep", "How?"), button("Sleep", "Why?")),
			]),
		).toEqual([
			"Pressing “Sleep: Ask (1)” asks Guide: How?",
			"Pressing “Sleep: Ask (2)” asks Guide: Why?",
		]);
	});

	test("of many names five are told, and how many more there are", async () => {
		const many = (n: number): Change[] =>
			Array.from({ length: n }, (_, at) => (def: SpaceDef) => {
				const page = pageOf(def, "bp");
				page.els[`part_${at}`] = text(`Part ${at}`);
				page.main.push(`part_${at}`);
			});
		const live = (n: number) =>
			changed(
				health,
				...many(n),
				boxed(
					"bp",
					"box",
					{},
					...Array.from({ length: n }, (_, at) => `part_${at}`),
				),
			);
		const box = [hello("bp"), when("box", until(40))];
		expect(await hereOf(live(5), "bp", box)).toEqual([
			"Only there at times: “Part 0”, “Part 1”, “Part 2”, “Part 3”, “Part 4”",
		]);
		expect(await hereOf(live(30), "bp", box)).toEqual([
			"Only there at times: “Part 0”, “Part 1”, “Part 2”, “Part 3”, “Part 4” and 25 more",
		]);
		const each = Array.from({ length: 7 }, (_, at) =>
			when(`part_${at}`, until(40)),
		);
		expect(await hereOf(live(9), "bp", [hello("bp"), ...each])).toEqual([
			"Only there at times: “Part 0”, “Part 1”, “Part 2”, “Part 3”, “Part 4” and 2 more",
		]);
	});
});

test("a plan that only gives other ids changes nothing", async () => {
	await expect(
		planOf(
			wholeAnswer(
				changed(health, (def) => {
					const page = pageOf(def, "log");
					page.els.every = elOf(def, "all");
					delete page.els.all;
					page.main = ["every"];
				}),
				"log",
				{ base: health },
			),
			{ cur: 1, from: 1, name: "Mine", cloth: "pine", def: health, past: [] },
		),
	).rejects.toThrow("nothing would change");
});

test("a plan that changes the cover alone, or the name, is one, and says so", async () => {
	expect(await hereOf(health, "bp", [], { cloth: "wine" })).toEqual([
		"The cover gets another colour: wine red",
	]);
	expect(await hereOf(health, "bp", [], { name: "Yours" })).toEqual([
		"The Space will be called “Yours”",
	]);
});
