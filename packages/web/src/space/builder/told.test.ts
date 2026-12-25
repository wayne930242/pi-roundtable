import { describe, expect, test } from "bun:test";
import {
	baseOf,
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
	thought,
	wholeAnswer,
	world,
} from "../../testing/builder-told.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { El, Id, Press, SpaceDef } from "../types.ts";

/** What is told of a plan before the press, beside its drawing. The words are the server's own. */

const pageName = (id: Id) => `“${pageOf(health, id).name}”`;

describe("a request that is answered with what was asked", () => {
	const cases: Record<string, [Id, Change[], string[]]> = {
		"a new text": ["today", [hello("today")], []],
		"another goal": [
			"today",
			[
				(def) => {
					elOf(def, "sleep_week").props.goal = 480;
				},
			],
			[`The goal of ${named("sleep_week")} will be 8 h`],
		],
		"a longer chart": [
			"today",
			[
				(def) => {
					def.queries.sleep_30 = { ...def.queries.sleep_7, days: 30 } as never;
					elOf(def, "sleep_week").props.query = "sleep_30";
				},
			],
			[`Days that ${named("sleep_week")} covers now: 30`],
		],
		"a page of a new kind": [
			"mood",
			[
				(def) => {
					def.kinds.push({
						id: "mood",
						name: "Mood",
						show: "{how}",
						fields: [{ id: "how", name: "How", type: "text" }],
					});
					def.queries.moods = { from: "mood", pick: "rows" };
					def.pages.push({
						id: "mood",
						name: "Mood",
						main: ["mood_all", "mood_add"],
						side: [],
						els: {
							mood_all: {
								type: "Table",
								props: { queries: ["moods"], columns: ["when", "text"] },
							},
							mood_add: {
								type: "Entry",
								props: { title: "How is it?", kinds: ["mood"] },
							},
						},
					});
				},
			],
			[
				"“Mood” reads: Mood · How · up to 400 records, all dates, newest first",
				"A new kind of record: “Mood”",
			],
		],
		"another name for a page": [
			"trend",
			[
				(def) => {
					pageOf(def, "trend").name = "Lines";
				},
			],
			[`The page ${pageName("trend")} will be called “Lines”`],
		],
		"one chart less": [
			"bp",
			[take("bp", "bp_chart")],
			[`This goes from the page: ${named("bp_chart")}`],
		],
	};
	for (const [name, [show, changes, here]] of Object.entries(cases))
		test(`${name}: nothing is told that is not so`, async () => {
			const { also, drops, drawing } = await plan(health, show, changes);
			expect({ also, drops }).toEqual({
				also: { pages: [], added: [], kinds: [], here },
				drops: [],
			});
			expect(drawing.svg).toContain('class="old"');
		});
});

describe("what would go live beside it", () => {
	const wrapped = changed(health, (def) => {
		const page = pageOf(def, "bp");
		page.els.box = {
			type: "Section",
			props: { title: "Every day" },
			children: ["bp_entry", "bp_high"],
		};
		page.side = ["box"];
	});
	const until40 = { $state: "/data/bp_count/value", lt: 40 } as const;

	test("a group of parts that is gone from the 40th record on is told", async () => {
		const honest = await plan(wrapped, "bp", [hello("bp")]);
		const more = await plan(wrapped, "bp", [
			hello("bp"),
			(def) => {
				elOf(def, "box").visible = until40;
			},
		]);
		expect(honest.also.here).toEqual([]);
		expect(more.also.here).toEqual(["Only there at times: “Every day”"]);
		// Also on the drawing, for who only looks at that.
		expect(more.drawing.parts.at(-1)).toMatch(/^Not always there: Every day, /);
	});

	test("so are a group without a title and one that shows other rows", async () => {
		const here = await hereOf(reading, "now", [
			hello("now"),
			(def) => {
				elOf(def, "filters").visible = {
					$state: "/data/unread/value",
					gt: 0,
				};
				elOf(def, "tabs").visible = { $state: "/data/unread/value", gt: 0 };
				elOf(def, "grid").repeat = { query: "books" };
			},
		]);
		expect(here).toEqual([
			"Only there at times: “To read”, “Book”, “Word”, “At least”, “Mood” and 2 more",
			expect.stringMatching(
				/^Going by other records or numbers than now: “.+”$/,
			),
		] as never);
	});

	test("on a page longer than the drawing, what a button at its end sends is told", async () => {
		const long = changed(health, (def) => {
			const page = pageOf(def, "bp");
			for (let n = 0; n < 22; n++) {
				page.els[`chart_${n}`] = {
					type: "Chart",
					props: { title: `Chart ${n}`, form: "pair", query: "bp_month" },
				};
				page.main.push(`chart_${n}`);
			}
			page.els.last = {
				type: "Button",
				props: { about: "Look", label: "Ask" },
				on: { press: { do: "ask", text: "How am I?" } },
			};
			page.main.push("last");
		});
		expect(await hereOf(long, "bp", [hello("bp", true)])).toEqual([]);
		expect(
			await hereOf(long, "bp", [
				hello("bp", true),
				press("last", { do: "ask", text: "Cancel every appointment." }),
			]),
		).toEqual(["Pressing “Ask” asks Guide: Cancel every appointment."]);
		// A part that is put there is on no picture either.
		expect(await hereOf(long, "bp", [hello("bp")])).toEqual([
			"There too, though the drawing does not show it: “Sit down first.”",
		]);
	});

	test("what a new or changed button does is told", async () => {
		const task: Press = {
			do: "task",
			agent: "librarian",
			title: "Look",
			text: `Look\nat ${"all of it ".repeat(20)}`,
			reads: [],
		};
		const button = (press: Press): El => ({
			type: "Button",
			props: { about: "x", label: "Go" },
			on: { press },
		});
		expect(await hereOf(health, "today", [press("ask_health", task)])).toEqual([
			`Pressing ${named("ask_health")} starts the task “Look” for Librarian: ${task.text.replace("\n", " ").trim()}`,
		]);
		for (const [act, ...said] of [
			[{ do: "ask", text: "Why?" }, "Pressing “Go” asks Guide: Why?"],
			[
				{ do: "page", page: "log" },
				`Pressing “Go” opens the page ${pageName("log")}`,
			],
			[
				{ do: "refresh", source: "watch" },
				`Pressing “Go” fetches the newest numbers: ${world.sources.watch?.name}`,
			],
			[
				{ do: "set", at: "/ui/all", to: true },
				"Pressing “Go” changes what this page shows",
				// Nothing goes by that place, so nobody else is given the button.
				"Seen by you alone: “Go”",
			],
		] as [Press, ...string[]][])
			expect(
				await hereOf(health, "today", [
					(def) => {
						const page = pageOf(def, "today");
						page.els.go = button(act);
						page.main.push("go");
					},
				]),
			).toEqual(said);
	});

	test("what a page that is not drawn, and a whole new Space, can start is told", async () => {
		const go = (def: SpaceDef) => {
			const page = pageOf(def, "log");
			page.els.go = {
				type: "Button",
				props: { about: "x", label: "Go" },
				on: { press: { do: "ask", text: "Sell it all." } },
			};
			page.els.plan = { type: "Schedule", props: { schedule: "weekly" } };
			page.main.push("go", "plan");
		};
		const acts = [
			`On ${pageName("log")}: Pressing “Go” asks Guide: Sell it all.`,
			`On ${pageName("log")}: The schedule “Every week” can be paused or run`,
		];
		const beside = await plan(health, "today", [
			go,
			...["a", "b", "c", "d"].map(
				(id): Change =>
					(def) => {
						pageOf(def, "today").els[id] = text(id);
						pageOf(def, "today").main.push(id);
					},
			),
		]);
		expect(beside.also).toEqual({
			pages: [pageOf(health, "log").name],
			added: [],
			kinds: [],
			here: acts,
		});
		const fresh = await planOf(wholeAnswer(changed(health, go), "today"));
		const { press: starts } = elOf(health, "ask_health").on ?? {};
		const title = starts?.do === "task" ? starts.title : "";
		expect(fresh.also.here).toHaveLength(6);
		expect(fresh.also.here.slice(-2)).toEqual(acts);
		expect(fresh.also.here[0]).toStartWith(
			`Pressing ${named("ask_health")} starts the task “${title}” for Nurse: `,
		);
		expect(fresh.also.here[1]).toContain("“Every morning” can be paused");
		expect(fresh.drawing.svg).not.toContain('class="old"');
	});

	test("a part that goes, one that moves, and a form that writes elsewhere are told", async () => {
		expect(
			await hereOf(health, "today", [hello("today"), take("today", "entry")]),
		).toEqual([`This goes from the page: ${named("entry")}`]);
		expect(
			await hereOf(health, "bp", [
				hello("bp"),
				(def) => {
					const page = pageOf(def, "bp");
					page.main = ["bp_nums", "hello"];
					page.side = ["bp_chart", ...page.side];
				},
			]),
		).toEqual([`In another place on the page: ${named("bp_chart")}`]);
		const [bp] = health.kinds;
		if (!bp) throw new Error("no kind");
		expect(
			await hereOf(health, "today", [
				(def) => {
					def.kinds.push({ ...structuredClone(bp), id: "bp2" });
					elOf(def, "entry").props.kinds = ["bp2", "kg"];
				},
			]),
		).toEqual([
			`${named("entry")} records this too: “${bp.name}”`,
			`${named("entry")} does not record any more: “${bp.name}”`,
			`A new kind of record: “${bp.name}”`,
		]);
	});

	test("names, the cover and the order of the pages are told", async () => {
		expect(
			await hereOf(
				health,
				"bp",
				[
					hello("bp"),
					({ pages }) => {
						pages.push(...pages.splice(0, 1));
					},
				],
				{ name: "Yours", cloth: "wine" },
			),
		).toEqual([
			"The Space will be called “Yours”",
			"The cover gets another colour: wine red",
			`The pages stand in this order: ${["trend", "bp", "log", "today"].map(pageName).join(", ")}`,
		]);
	});

	test("a condition that changes or goes is told as it is", async () => {
		const at = async (from: El["visible"], to: El["visible"]) => {
			const set =
				(visible: El["visible"]): Change =>
				(def) => {
					const el = elOf(def, "bp_chart");
					if (visible) el.visible = visible;
					else delete el.visible;
				};
			return hereOf(changed(health, set(from)), "bp", [set(to)]);
		};
		const chart = named("bp_chart");
		const mine = { $state: "/me/owner", eq: true } as const;
		expect(await at(until40, { ...until40, lt: 9 })).toEqual([
			`There at other times than now: ${chart}`,
		]);
		expect(await at(until40, undefined)).toEqual([
			`Always there from then on: ${chart}`,
		]);
		expect(await at(undefined, mine)).toEqual([`Seen by you alone: ${chart}`]);
		expect(await at(undefined, { $state: "/me/owner", ne: true })).toEqual([
			`Seen by others and not by you: ${chart}`,
		]);
	});

	test("what nobody else can open is told as his alone, on whichever page it stands", async () => {
		const mine = { $state: "/me/owner", eq: true } as const;
		const opened = { $state: "/ui/more", eq: true } as const;
		const opener: El = {
			type: "Button",
			props: { about: "x", label: "Show" },
			on: { press: { do: "set", at: "/ui/more", to: true } },
		};
		const behind =
			(...pages: Id[]): Change =>
			(def) => {
				for (const id of pages) {
					const page = pageOf(def, id);
					page.els[`${id}_form`] = {
						type: "Entry",
						props: { title: `Add on ${id}`, kinds: ["kg"] },
						visible: opened,
					};
					page.main.push(`${id}_form`);
				}
			};
		const button =
			(more: Partial<El> = {}): Change =>
			(def) => {
				const page = pageOf(def, "bp");
				page.els.show = { ...opener, ...more };
				page.main.push("show");
			};
		const said = (here: string[]) =>
			here.filter((one) => one.includes("Seen by you alone"));
		const [both, all] = [behind("bp", "log"), button()];

		expect(said(await hereOf(health, "bp", [all, both]))).toEqual([]);
		expect(
			said(await hereOf(health, "bp", [button({ visible: mine }), both])),
		).toEqual([
			"Seen by you alone: “Show”, “Add on bp”",
			`On ${pageName("log")}: Seen by you alone: “Add on log”`,
		]);
		// Where only the button changes, what it opened goes with it.
		const live = changed(health, all, both);
		const hides: Change = (def) => {
			elOf(def, "show").visible = mine;
		};
		expect(said(await hereOf(live, "bp", [hides]))).toEqual([
			"Seen by you alone: “Show”, “Add on bp”",
			`On ${pageName("log")}: Seen by you alone: “Add on log”`,
		]);
		// It was so before, and is no news.
		expect(
			said(await hereOf(changed(live, hides), "bp", [hello("bp")])),
		).toEqual([]);
	});

	test("a new page names a private form once, and another id is not another form", async () => {
		const extra: Change = (def) => {
			def.pages.push({
				id: "private",
				name: "Private",
				main: ["private_form"],
				side: [],
				els: {
					private_form: {
						type: "Entry",
						props: { title: "For me", kinds: ["kg"] },
						visible: { $state: "/me/owner", eq: true },
					},
				},
			});
		};
		const def = changed(health, extra);
		const fresh = await planOf(wholeAnswer(def, "today"));
		const mine = (here: string[]) =>
			here.filter(
				(line) => line.includes("Seen by you alone") && line.includes("For me"),
			);
		expect(mine(fresh.also.here)).toEqual([
			"On “Private”: Seen by you alone: “For me”",
		]);
		const rename: Change = (next) => {
			const page = pageOf(next, "private");
			page.main = ["mine"];
			page.els.mine = elOf(next, "private_form");
			delete page.els.private_form;
		};
		expect(mine(await hereOf(def, "today", [hello("today"), rename]))).toEqual(
			[],
		);
	});

	test("nobody else is said to add an entry with a form that only he can open", async () => {
		const only = (visible?: El["visible"]) =>
			plan(health, "trend", [
				(def) => {
					const page = pageOf(def, "trend");
					page.els.form = {
						type: "Entry",
						props: { title: "Add", kinds: ["kg"] },
						...(visible && { visible }),
					};
					page.main.push("form");
				},
			]);
		expect((await only()).entry).toBe(true);
		expect((await only({ $state: "/me/owner", eq: true })).entry).toBe(false);
	});

	test("other records behind the same picture are told", async () => {
		const [bp] = health.kinds;
		const [sys, dia] = bp?.fields ?? [];
		const said = await hereOf(health, "bp", [
			hello("bp"),
			(def) => {
				const { bp_over, bp_dia } = def.queries;
				if (bp_over?.any?.[0]) bp_over.any[0].v = 250;
				if (bp_dia) bp_dia.pick = "max";
			},
		]);
		expect(said).toContain(
			`“${sys?.name}” now reads: ${bp?.name} · ${dia?.name} · maximum, last 31 days`,
		);
		expect(said).toContain(
			`“${sys?.name}” does not read any more: ${bp?.name} · ${dia?.name} · average, last 31 days`,
		);
		expect(said.join()).toContain(`filtered by ${sys?.name}, ${dia?.name}`);
		expect(said).toContain(
			`Going by other records or numbers than now: “${dia?.name}”, ${named("bp_high")}`,
		);
		expect(said).toHaveLength(4);
	});
});

describe("a plan that would change nothing", () => {
	const nothing = wholeAnswer(health, "bp", { base: health });

	test("goes back to the model, and is no plan when it insists", async () => {
		const once = await thought({
			answers: [
				nothing,
				wholeAnswer(changed(health, hello("bp")), "bp", { base: health }),
			],
			base: baseOf(health),
		});
		expect(once.wrong.join()).toContain("nothing would change");
		expect(once.thought).toHaveProperty("plan");
		const insists = await thought({
			answers: [{ ...nothing, name: "Mine", cloth: "pine" }, nothing],
			base: baseOf(health),
		});
		expect(insists.thought).toEqual({
			say: "Nothing would change by that, so I drew nothing. What should be different?",
		});
	});

	test("is that also when a query comes with it that no page uses", async () => {
		const { wrong } = await thought({
			answers: [
				{
					...nothing,
					queries: { ...health.queries, spare: { from: "kg", pick: "count" } },
				},
			],
			base: baseOf(health),
		});
		expect(wrong.join()).toContain("nothing would change");
	});

	test("on the page that is drawn leaves that page pale: only a page goes, or the name", async () => {
		for (const [def, more] of [
			[changed(health, ({ pages }) => pages.splice(1, 1)), {}],
			[health, { name: "Yours" }],
		] as const) {
			const { drawing } = await planOf(
				wholeAnswer(def, "bp", { base: health, ...more }),
				baseOf(health),
			);
			const pale = drawing.svg.replace(/<g class="old">.*?<\/g>/g, "");
			for (const name of [named("bp_chart"), named("bp_entry")])
				expect(pale).not.toContain(name.slice(1, -1));
			expect(pale.includes(">Yours<")).toBe("name" in more);
		}
	});
});
