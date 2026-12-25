import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	onePageMore,
} from "../../testing/builder-host.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import { health } from "../example/health.ts";
import type { Page, SpaceDef } from "../types.ts";

/** What he presses for is all that is built: the server says what else would change. */
describeDb("a plan that changes more than its drawing shows", () => {
	let host: BuilderHost;
	const seeded = () =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [health] });
	const nameOf = (id: string) =>
		health.pages.find((page) => page.id === id)?.name ?? "";
	const [bp, kg] = health.kinds as [
		SpaceDef["kinds"][number],
		SpaceDef["kinds"][number],
	];
	const weightReading = `“Every weight” reads: ${kg.name} · ${kg.fields[0]?.name} · up to 400 records, all dates, newest first`;
	const otherWeight = `On “Weight”: ${weightReading}`;
	const emptied: Page = {
		id: "today",
		name: nameOf("today"),
		main: ["bye"],
		side: [],
		els: { bye: { type: "Text", props: { text: "Bye" } } },
	};
	const kept = (...ids: string[]) => ids.map((keep) => ({ keep }));

	beforeAll(async () => {
		host = await builderHost();
	}, 30_000);
	afterAll(async () => host?.stop());
	afterEach(async () => {
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
	});

	test("an honest request changes nothing else, and says so", async () => {
		const space = await seeded();
		const weight = await host.drawn("A page for weight", onePageMore(), space);
		expect(weight).toMatchObject({
			also: { pages: [], added: [], kinds: [], here: [weightReading] },
			drawing: { page: "Weight" },
		});
		// A page sent back word for word is as good as kept.
		const { pages } = onePageMore();
		const repeated = await host.drawn(
			"A page for weight",
			onePageMore({ pages: [health.pages[0], ...pages.slice(1)] }),
			space,
		);
		expect(repeated.also).toEqual({
			pages: [],
			added: [],
			kinds: [],
			here: [weightReading],
		});
		const fresh = await host.drawn("Log my weight", answerFor());
		// Of a new Space he sees one page, and is told the names of the others.
		expect(fresh).toMatchObject({
			also: {
				pages: [],
				added: ["trend", "bp", "log"].map(nameOf),
				kinds: [],
				// On whichever page they stand: what a press would send or start, and what a form records.
				here: [
					expect.stringMatching(
						/^Pressing “.+” starts the task “.+” for .+: ./,
					),
					expect.stringMatching(/^On “.+”: Pressing “.+” asks .+: ./),
					expect.stringMatching(/^On “.+”: “.+” records: “.+”$/),
				],
			},
			drawing: { page: nameOf("today") },
		});
	});

	test("a mark that moves on pages that are kept is told, and the page it changes most is drawn", async () => {
		const space = await seeded();
		const flag = {
			label: "High",
			any: [{ f: "sys", op: "gt", v: 250 }],
		};
		const open = await host.drawn(
			"A page for weight",
			onePageMore({ kinds: [{ ...bp, flag }] }),
			space,
		);
		expect(open.also).toEqual({
			pages: [nameOf("today"), nameOf("log")],
			added: ["Weight"],
			kinds: [bp.name],
			here: [otherWeight],
		});
		expect(open.drawing?.page).toBe(nameOf("bp"));
		await host.press("build", open.id);
		const { live } = await host.settled(open.id, "live");
		expect(live?.page).toBe("bp");
		expect(live?.fresh.toSorted()).toEqual([
			"bp_chart",
			"bp_entry",
			"bp_high",
			"bp_nums",
		]);
	});

	test("a page that is emptied beside the one he asked for is the one he is shown", async () => {
		const space = await seeded();
		const { pages } = onePageMore();
		const open = await host.drawn(
			"A page for weight",
			onePageMore({ pages: [emptied, ...pages.slice(1)] }),
			space,
		);
		expect(open.drawing?.page).toBe(nameOf("today"));
		const here = [
			expect.stringMatching(/^This goes from the page: “.+”, “.+”$/),
		];
		expect(open.also).toEqual({
			pages: [],
			added: ["Weight"],
			kinds: [],
			here: [...here, otherWeight],
		} as never);

		// A smaller change is named beside the drawing.
		const [, trend] = health.pages as [Page, Page];
		const more = await host.drawn(
			"A page for weight",
			onePageMore({
				pages: [
					emptied,
					{ ...trend, name: "Lines" },
					...kept("bp", "log"),
					pages.at(-1),
				],
			}),
			space,
		);
		expect(more.drawing?.page).toBe(nameOf("today"));
		expect(more.also).toEqual({
			pages: [trend.name],
			added: ["Weight"],
			kinds: [],
			here: [
				...here,
				`The page “${trend.name}” will be called “Lines”`,
				otherWeight,
			],
		} as never);
	});

	test("an answer that shows a page it leaves alone goes back", async () => {
		const space = await seeded();
		const answer = {
			will: "Better.",
			did: "Better",
			pages: [emptied, ...kept("trend", "bp", "log")],
			show: "log",
			notes: [],
		};
		const asked = await host.ask("Make it better", space);
		(await host.model.next()).answer(JSON.stringify(answer));
		const again = await host.model.next();
		const { wrong } = JSON.parse(again.text);
		expect(wrong.join()).toMatch(/`show`.*`log`.*`today`/);
		again.answer(JSON.stringify({ ...answer, show: "today" }));
		const open = await host.settled(asked.turn.id, "open");
		expect(open).toMatchObject({
			also: { pages: [], added: [], kinds: [], here: [expect.any(String)] },
			drawing: { page: nameOf("today") },
		});
	});

	test("what a kept page reads and what a query asks count, a new field that no page names does not", async () => {
		const space = await seeded();
		const pulse = {
			id: "pulse",
			name: "Pulse",
			type: "number",
			optional: true,
		};
		const open = await host.drawn(
			"Add a pulse",
			{
				will: "Blood pressure has a pulse.",
				did: "Has a pulse",
				kinds: [{ ...bp, fields: [...bp.fields, pulse] }],
				pages: kept("today", "trend", "bp", "log"),
				show: "bp",
				notes: [],
			},
			space,
		);
		// The forms of both pages have one more field. The table of the last page reads as before.
		expect(open).toMatchObject({
			also: {
				pages: [nameOf("today")],
				added: [],
				kinds: [bp.name],
				here: [],
			},
			drawing: { page: nameOf("bp") },
		});
		const [today] = health.pages as [Page];
		const asked = await host.drawn(
			"Two weeks of sleep",
			{
				will: "Two weeks of sleep.",
				did: "Two weeks",
				kinds: [kg],
				queries: { sleep_7: { ...health.queries.sleep_7, days: 14 } },
				pages: [today, ...kept("trend", "bp", "log")],
				show: "today",
				notes: [],
			},
			space,
		);
		expect(asked).toMatchObject({
			also: {
				pages: [],
				added: [],
				kinds: [],
				here: [
					`Days that “${today.els.sleep_week?.props.title}” covers now: 14`,
				],
			},
			drawing: { page: today.name },
		});
	});

	test("a plan that changes nothing goes back, and one that insists is no plan to press", async () => {
		const space = await seeded();
		const nothing = JSON.stringify({
			will: "Only above 250 is high now.",
			did: "Marks above 250",
			pages: kept("today", "trend", "bp", "log"),
			show: "bp",
			notes: [],
		});
		const asked = await host.ask("Mark above 250", space);
		(await host.model.next()).answer(nothing);
		const again = await host.model.next();
		expect(JSON.parse(again.text).wrong.join()).toContain(
			"nothing would change",
		);
		again.answer(nothing);
		await host.settledAs(asked.turn.id, "say");
		expect(await host.turn(asked.turn.id)).toMatchObject({
			text: "Nothing would change by that, so I drew nothing. What should be different?",
		});
		expect(await host.model.quiet()).toBe(true);
		expect((await host.versions(space)).versions).toHaveLength(1);
	});
});
