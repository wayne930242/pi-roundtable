import { describe, expect, test } from "bun:test";
import {
	all,
	asked,
	boxed,
	boxes,
	guarded,
	into,
	mine,
	swap,
	until,
	unwrap,
	wrap,
} from "../../testing/boxes-space.ts";
import {
	type Change,
	changed,
	elOf,
	hello,
	hereOf,
	named,
	pageOf,
	plan,
	press,
	take,
} from "../../testing/builder-told.ts";
import { health } from "../example/health.ts";
import type { Id, SpaceDef } from "../types.ts";

/** He is told what he would meet otherwise, and not how the boxes around it stand. */

const here = async (live: SpaceDef, page: Id, change: Change) => {
	const told = await hereOf(live, page, [hello(page), change]);
	return told;
};
/** The same while another page is drawn, without the name that each sentence begins with. */
const aside = async (live: SpaceDef, page: Id, change: Change) => {
	const drawn = live.pages.find(({ id }) => id !== page)?.id ?? "";
	const { also } = await plan(live, drawn, [asked(drawn), change]);
	const lead = `On “${pageOf(live, page).name}”: `;
	return also.here.flatMap((said) =>
		said.startsWith(lead) ? said.slice(lead.length) : [],
	);
};
const ways = [
	["drawn", here],
	["not drawn", aside],
] as const;
const [entry, high, chart] = ["bp_entry", "bp_high", "bp_chart"].map((id) =>
	named(id),
);
const at40 = { $state: "/data/bp_count/value", lt: 40 } as const;

for (const [how, told] of ways)
	describe(`on a page that is ${how}`, () => {
		test("a part that goes into a box that comes and goes is told with the condition of that box", async () => {
			const live = boxed(at40);
			expect(await told(live, "bp", into("bp", "bp_chart", "own"))).toEqual([
				`Only there at times: ${chart}`,
				`In another place on the page: ${chart}`,
			]);
			expect(await told(live, "bp", into("bp", "bp_chart", "side"))).toEqual([
				`In another place on the page: ${chart}`,
			]);
			expect(await told(live, "bp", into("bp", "bp_high", "side"))).toEqual([
				`Always there from then on: ${high}`,
			]);
		});

		test("a box that he alone sees goes: its parts stay, others see them, and none is said to go", async () => {
			expect(await told(boxed(mine), "bp", unwrap("bp", "own"))).toEqual([
				`Seen by others too from then on: ${entry}, ${high}`,
			]);
			expect(
				await told(boxed(mine), "bp", take("bp", "own", "bp_entry", "bp_high")),
			).toEqual([`This goes from the page: ${entry}, ${high}`]);
		});

		test("a box that goes, or another one in its place, takes nothing away", async () => {
			expect(await told(boxes, "one", unwrap("one", "box"))).toEqual([
				"Changed as well: “Alpha”, “Every walk”, “Way”, “Gamma”",
			]);
			expect(await told(boxes, "one", unwrap("one", "grid"))).toEqual([
				"Changed as well: “Way”, “Gamma”",
			]);
			expect(
				await told(
					boxes,
					"one",
					all(
						unwrap("one", "col"),
						wrap(
							"one",
							"cells",
							{ type: "Grid", props: { cols: 2 } },
							"first",
							"second",
						),
					),
				),
			).toEqual(["Changed as well: “First”, “Second”"]);
			expect(
				await told(boxes, "one", wrap("one", "pair", {}, "form", "col")),
			).toEqual(["Changed as well: “Note it”, “First”, “Second”"]);
		});

		test("of a heading that goes over parts that stay, the heading is told", async () => {
			expect(await told(boxes, "one", unwrap("one", "sec"))).toEqual([
				"Without this heading from then on: “Runs”",
			]);
			expect(
				await told(boxes, "one", take("one", "sec", "chart", "ask")),
			).toEqual(["This goes from the page: “Runs”, “Run line”, “Ask”"]);
			expect(
				await told(boxes, "one", all(unwrap("one", "sec"), take("one", "ask"))),
			).toEqual([
				"This goes from the page: “Ask”",
				"Without this heading from then on: “Runs”",
			]);
		});

		test("what a box that is there only at times had in it is told as a whole by its heading", async () => {
			const set: Change = (def) => {
				elOf(def, "sec").visible = until(40);
			};
			expect(await told(boxes, "one", set)).toEqual([
				"Only there at times: “Runs”",
			]);
			// The heading alone would not tell him that this one is in it now.
			expect(
				await told(boxes, "one", all(into("one", "alpha", "sec"), set)),
			).toContain("Only there at times: “Run line”, “Ask”, “Alpha”");
		});

		test("two boxes with a condition each count together", async () => {
			// “First” has one of its own and one of its box; the box loses its.
			const apart = changed(guarded, (def) => {
				elOf(def, "col").visible = { $state: "/data/km/value", gt: 5 };
			});
			expect(
				await told(apart, "one", (def) => {
					delete elOf(def, "col").visible;
				}),
			).toEqual([
				"There at other times than now: “First”",
				"Always there from then on: “Second”",
			]);
			expect(await told(guarded, "one", into("one", "way", "sec"))).toContain(
				"Seen by you alone: “Way”",
			);
			expect(
				await told(guarded, "one", (def) => {
					elOf(def, "way").visible = mine;
				}),
			).toEqual(["Seen by nobody from then on: “Way”"]);
		});

		test("a condition that says less than another one on the same number changes nothing", async () => {
			const second = "Always there from then on: “Second”";
			// “First” is there below 7, and so its box below 40 told nothing of it.
			expect(
				await told(guarded, "one", (def) => {
					delete elOf(def, "col").visible;
				}),
			).toEqual([second]);
			const over = (gte: number) => ({ $state: "/data/n/value", gte }) as const;
			const above = changed(guarded, (def) => {
				elOf(def, "first").visible = over(40);
				elOf(def, "col").visible = over(7);
			});
			expect(
				await told(above, "one", (def) => {
					delete elOf(def, "col").visible;
				}),
			).toEqual([second]);
			// A narrower one, one the other way, and one on another number do.
			for (const visible of [
				until(3),
				over(3),
				{ $state: "/data/km/value", lt: 40 } as const,
			])
				expect(
					await told(guarded, "one", (def) => {
						elOf(def, "col").visible = visible;
					}),
				).toEqual(["There at other times than now: “First”, “Second”"]);
		});

		test("of two headings that read the same, the one that goes is told", async () => {
			const two = changed(
				boxes,
				wrap(
					"one",
					"again",
					{ type: "Section", props: { title: "Runs" } },
					"form",
				),
			);
			expect(await told(two, "one", unwrap("one", "again"))).toEqual([
				"Without this heading from then on: “Runs”",
			]);
			// Another box under the same words is no heading less.
			expect(
				(
					await told(
						two,
						"one",
						all(
							unwrap("one", "again"),
							wrap(
								"one",
								"other",
								{ type: "Fold", props: { title: "Runs" } },
								"form",
							),
						),
					)
				).join(),
			).not.toContain("Without this heading");
		});

		test("the field of a number, written out, is told where the number is called by it", async () => {
			const live = changed(boxes, (def) => {
				def.queries.newest = { from: "walk", pick: "last" };
				const page = pageOf(def, "one");
				page.main.unshift("newest");
				page.els.newest = {
					type: "Numbers",
					props: { lead: "newest", rest: ["n"] },
				};
			});
			const out: Change = ({ queries: { newest } }) => {
				if (newest) newest.of = "km";
			};
			const { also } = await plan(live, "two", [out, hello("two")]);
			expect(also.pages).toEqual(["One"]);
			// On the drawing he reads what it is called.
			expect(await told(live, "one", out)).toEqual(
				how === "drawn" ? [] : ["Changed as well: “Distance”"],
			);
		});

		test("a condition goes by what its query asks", async () => {
			expect(
				await told(guarded, "one", (def) => {
					if (def.queries.n) def.queries.n.days = 7;
				}),
			).toContain("There at other times than now: “First”, “Second”");
			// The very same question under another name is no other time.
			expect(
				(
					await told(guarded, "one", (def) => {
						def.queries.n2 = { from: "walk", pick: "count" };
						elOf(def, "col").visible = { $state: "/data/n2/value", lt: 40 };
					})
				).join(),
			).not.toContain("times");
		});

		test("a part that goes into a box that repeats, or comes out of one, is told so", async () => {
			expect(await told(boxes, "one", into("one", "alpha", "each"))).toEqual([
				"There once for each record: “Alpha”",
				"In another place on the page: “Alpha”",
			]);
			expect(await told(boxes, "one", unwrap("one", "each"))).toEqual([
				"There only once from then on: “Line”",
			]);
			expect(
				await told(boxes, "one", (def) => {
					elOf(def, "each").repeat = { query: "far" };
				}),
			).toEqual(["Going by other records or numbers than now: “Line”"]);
		});

		test("a part that goes behind another tab or a press is in another place", async () => {
			expect(
				await told(boxes, "one", (def) => {
					elOf(def, "left").children = ["east"];
					pageOf(def, "one").els.right2 = {
						type: "Stack",
						props: {},
						children: ["north", "right"],
					};
					elOf(def, "tabs").children = ["left", "right2"];
				}),
			).toContain("In another place on the page: “North”");
			expect(await told(boxes, "one", into("one", "alpha", "more"))).toContain(
				"In another place on the page: “Alpha”",
			);
			// Another name for the tab moves nothing.
			expect(
				(
					await told(boxes, "one", (def) => {
						elOf(def, "tabs").props.names = ["Left", "Last"];
					})
				).join(),
			).not.toContain("another place");
		});

		test("a sentence that becomes a form, and a form that becomes a sentence, tell what is recorded", async () => {
			const kg = `“${health.kinds[1]?.name}”`;
			const both = health.kinds.map(({ name }) => `“${name}”`).join(", ");
			const [finding, form] = [named("finding"), named("entry")];
			const title = (words: string) => words.slice(1, -1);
			const kind = (part: string | undefined) =>
				how === "drawn" ? [] : [`Another kind of part than now: ${part}`];
			expect(
				await told(
					health,
					"trend",
					swap("trend", "finding", {
						type: "Entry",
						props: { title: title(finding), kinds: ["kg"] },
					}),
				),
			).toEqual([`${finding} records this too: ${kg}`, ...kind(finding)]);
			expect(
				await told(
					health,
					"today",
					swap("today", "entry", {
						props: { title: title(form), text: "Later" },
					}),
				),
			).toEqual([`${form} does not record any more: ${both}`, ...kind(form)]);
		});

		test("another part with another name under the same id is one that goes and one that comes", async () => {
			const said = await told(
				boxes,
				"one",
				swap("one", "chart", { props: { text: "Rest a while" } }),
			);
			expect(said[0]).toBe("This goes from the page: “Run line”");
			expect(said.slice(1)).toEqual(
				how === "drawn"
					? []
					: ["There too, though the drawing does not show it: “Rest a while”"],
			);
		});

		test("a limit or a goal that is taken away is told", async () => {
			expect(
				await told(health, "bp", (def) => {
					delete elOf(def, "bp_chart").props.limit;
				}),
			).toEqual([`${chart} has no limit any more`]);
			expect(
				await told(health, "today", (def) => {
					delete elOf(def, "sleep_week").props.goal;
				}),
			).toEqual([`${named("sleep_week")} has no goal any more`]);
		});
	});

test("a new heading further down than the drawing goes is told", async () => {
	const long = asked("one", 40);
	const heading = wrap(
		"one",
		"over",
		{ type: "Section", props: { title: "Boxed" } },
		"col",
	);
	const { also } = await plan(guarded, "one", [long, heading]);
	expect(also.here).toContain(
		"There too, though the drawing does not show it: “Boxed”",
	);
	// Where it is drawn he sees it.
	expect(await hereOf(guarded, "one", [asked("one", 2), heading])).toEqual([]);
});

test("a default that is written out, or left out again, is no change", async () => {
	const written: Change = (def) => {
		const { all_bp } = def.queries;
		if (all_bp) Object.assign(all_bp, { order: "new", limit: 400 });
		// Neither a source nor a query with a name is called by its field.
		const { sleep_7, named } = def.queries;
		if (sleep_7) sleep_7.of = "value";
		if (named) named.of = "sys";
		pageOf(def, "bp").els.own = {
			type: "Stack",
			props: { dir: "down" },
			children: ["bp_entry", "bp_high"],
		};
	};
	const live = changed(boxed(), (def) => {
		def.queries.named = { name: "Newest", from: "bp", pick: "last" };
		const page = pageOf(def, "bp");
		page.side.push("newest");
		page.els.newest = {
			type: "Numbers",
			props: { lead: "named", rest: [] },
		};
	});
	for (const [from, change] of [
		[live, written],
		[
			changed(live, written),
			(def: SpaceDef) => Object.assign(def, structuredClone(live)),
		],
	] as const) {
		const { also, fresh } = await plan(from, "log", [change, hello("log")]);
		expect(also).toEqual({ pages: [], added: [], kinds: [], here: [] });
		expect(fresh).toEqual(["hello"]);
		await expect(plan(from, "log", [change])).rejects.toThrow(
			"nothing would change",
		);
	}
});

test("the title of a task is told with its words", async () => {
	const task = (title: string) =>
		hereOf(health, "today", [
			press("ask_health", {
				do: "task",
				agent: "librarian",
				title,
				text: "Look at my sleep.",
				reads: [],
			}),
		]);
	expect(await task("Cancel every appointment")).toEqual([
		`Pressing ${named("ask_health")} starts the task “Cancel every appointment” for Librarian: Look at my sleep.`,
	]);
});
