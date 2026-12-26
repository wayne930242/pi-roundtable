// How old the numbers of a page are: a day that is not today, and a source that cannot be reached.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SpaceView } from "../../src/api-types.ts";
import { whenOf } from "../../src/space/clock.ts";
import { checkDef } from "../../src/space/definition.ts";
import { health, healthHost } from "../../src/space/example/health.ts";
import type { El, Page, SpaceDef } from "../../src/space/types.ts";
import { loadBuiltInMessages, translate } from "../lib/messages.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const FAILED =
	"Watch could not be reached. These are still the numbers of 1/31 07:12.";
const part = (el: string) => f.find(`[data-el="${el}"]`);
/** The elements that say so, each as often as it does; one with a control has that in its line. */
const saying = () =>
	[...f.page.container.querySelectorAll('.space-copy[role="alert"]')].map(
		(line) => {
			expect(line.textContent).toStartWith(FAILED);
			return line.closest("[data-el]")?.getAttribute("data-el");
		},
	);
const open = async (def: SpaceDef, more: Partial<SpaceView> = {}) => {
	server = spaceServer([{ def, more }]);
	await f.open(server);
	await f.show();
};
/** The watch stands like this now, and the page is told. */
const watch = async (now: SpaceServer["watch"]) => {
	server.watch = now;
	await f.page.act(async () => {
		await f.book.space(uuid(1)).load();
	});
};
/** The example with one page made of these elements, `main` as they come. */
function pageOf(els: Record<string, El>, main = Object.keys(els)): SpaceDef {
	const page: Page = { id: "one", name: "One", main, side: [], els };
	const def = { ...structuredClone(health), pages: [page] };
	expect(checkDef(def, undefined, healthHost)).toMatchObject({ ok: true });
	return def;
}
const numbers = (refresh?: string): El => ({
	type: "Numbers",
	props: {
		lead: "sleep_last",
		rest: ["hrv_last"],
		...(refresh && { refresh }),
	},
});
const chart: El = {
	type: "Chart",
	props: { title: "Nights", form: "bars", query: "sleep_7" },
};
const bp: El = { type: "Numbers", props: { lead: "bp_last", rest: [] } };

for (const locale of [undefined, "zh-TW"] as const) {
	test(`source notices join every pair of states cleanly (${locale ?? "en"})`, async () => {
		try {
			await loadBuiltInMessages(locale);
			await open(pageOf({ nums: numbers("watch") }));
			for (const at of [null, "2026-01-31T07:12:00Z"])
				for (const status of [
					{},
					{ busy: true },
					{ failed: true },
					{ busy: true, failed: true },
				] as const)
					for (const filling of [false, true])
						for (const incomplete of [false, true]) {
							await watch({
								at,
								...status,
								...(filling && { filling: true }),
								...(incomplete && { incomplete: true }),
							});
							const line = f.find(".space-copy span")?.textContent ?? "";
							expect(line).not.toBe("");
							expect(line).not.toMatch(/[.,。，·] *[.,。，·]/u);
							expect(
								line.includes(translate(" · older days are still coming")),
							).toBe(filling);
							expect(
								line.includes(translate(" · some older days are unavailable")),
							).toBe(incomplete);
						}
		} finally {
			await loadBuiltInMessages(undefined);
		}
	});

	test(`empty source charts distinguish no data, fetching and failure (${locale ?? "en"})`, async () => {
		try {
			await loadBuiltInMessages(locale);
			server = spaceServer([{ def: pageOf({ chart }), empty: true }]);
			await f.open(server);
			await f.show();
			const words = () => f.find(".space-plot-none")?.textContent ?? "";
			expect(words()).toContain(
				translate("Nothing from {name} yet", { name: "Watch" }),
			);
			expect(words()).not.toContain(
				translate("Nothing recorded yet. The chart starts with the first one."),
			);
			for (const state of [
				{ busy: true },
				{ filling: true },
				{ busy: true, failed: true },
			] as const) {
				await watch(state);
				expect(words()).toContain(
					translate("Asking {name} for numbers", { name: "Watch" }),
				);
			}
			await watch({ failed: true, filling: true });
			expect(words()).toContain(
				translate("{name} could not be reached.", { name: "Watch" }),
			);
		} finally {
			await loadBuiltInMessages(undefined);
		}
	});
}

test("a last number that is not of today says of which day it is", async () => {
	const now = new Date();
	server = spaceServer();
	server.until = now;
	await f.open(server);
	await f.show();
	const days = () =>
		[...(part("nums")?.querySelectorAll(".space-when") ?? [])].map(
			({ textContent }) => textContent,
		);
	// The watch is of today, and the blood pressure was taken on the last day of January.
	const january = whenOf("2026-01-31", "UTC", now);
	expect(days()).toEqual([january]);
	const old = new Date(now.getTime() - 5 * 86_400_000);
	server.until = old;
	await watch({});
	const then = whenOf(old.toISOString().slice(0, 10), "UTC", now);
	expect(days()).toEqual([then, then, then, january, then]);
	expect(part("nums")?.querySelector(".space-lead")?.textContent).toContain(
		then,
	);
});

test("a number worked out from many days, or from none, names no day", async () => {
	const def = structuredClone(health);
	def.pages = def.pages.filter(({ id }) => id === "bp");
	await open(def);
	expect(part("bp_nums")?.textContent).toMatch(/\d/);
	expect(f.find(".space-when")).toBeNull();
	await f.reset();
	server = spaceServer([{ empty: true }]);
	await f.open(server);
	await f.show();
	expect(part("nums")?.textContent).toContain("—");
	expect(f.find(".space-when")).toBeNull();
});

test("partial ranges say so until the next update, with or without a refresh control", async () => {
	const note = "older days are still coming";
	const pages: Record<string, El>[] = [
		{ chart },
		{ chart, nums: numbers("watch") },
		{
			chart,
			ask: {
				type: "Button",
				props: { about: "Numbers", label: "Ask" },
				on: { press: { do: "refresh", source: "watch" } },
			},
		},
	];
	for (const els of pages) {
		await open(pageOf(els));
		await watch({ filling: true });
		expect(f.page.container.querySelectorAll(".space-copy")).toHaveLength(1);
		expect(f.text()).toContain(note);
		await watch({});
		expect(f.text()).not.toContain(note);
		await f.reset();
	}
	await open(pageOf({ chart }), { by: "Owner" });
	await watch({ filling: true });
	expect(f.find(".space-copy")).toBeNull();
	await f.reset();
	try {
		await loadBuiltInMessages("zh-TW");
		await open(pageOf({ chart }));
		await watch({ filling: true });
		const translated = translate(" · older days are still coming");
		expect(translated).toMatch(/\p{Script=Han}/u);
		expect(f.text()).toContain(translated);
	} finally {
		await loadBuiltInMessages(undefined);
	}
});

test("a passed-over day is unavailable, not a day promised to arrive", async () => {
	await open(pageOf({ chart }));
	await watch({ incomplete: true });
	expect(f.text()).toContain("some older days are unavailable");
	expect(f.text()).not.toContain("older days are still coming");
	await watch({});
	expect(f.find(".space-copy")).toBeNull();
});

test("numbers of a source that cannot be reached say so in their place, once on a page", async () => {
	await open(pageOf({ bp, nums: numbers(), chart }));
	expect(saying()).toEqual([]);
	await watch({ failed: true });
	expect(saying()).toEqual(["nums"]);
	// It is asked again, and then reached.
	await watch({ busy: true });
	expect(f.find(".space-copy")).toBeNull();
	await watch({});
	expect(f.find(".space-copy")).toBeNull();
});

test("a part that offers to ask again says it alone", async () => {
	await open(pageOf({ chart, nums: numbers("watch") }));
	await watch({ failed: true });
	const [line] = f.page.container.querySelectorAll('.space-copy[role="alert"]');
	expect(f.page.container.querySelectorAll(".space-copy")).toHaveLength(1);
	expect(line?.closest("[data-el]")).toBe(part("nums"));
	await f.reset();
	const ask: El = {
		type: "Button",
		props: { about: "New numbers", label: "Ask" },
		on: { press: { do: "refresh", source: "watch" } },
	};
	await open(pageOf({ chart, ask }));
	await watch({ failed: true });
	expect(saying()).toEqual(["ask"]);
	// Who sees no button is told where the numbers stand.
	await f.reset();
	await open(pageOf({ chart, ask }), { by: "Owner" });
	await watch({ failed: true });
	expect(saying()).toEqual(["chart"]);
});

test("a sentence and a part that holds the numbers say so too, and a page without them does not", async () => {
	const finding: El = {
		type: "Text",
		props: {
			text: {
				// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
				$template: "Short nights: ${/data/short_count/text}",
			},
		},
	};
	await open(pageOf({ bp, finding }));
	await watch({ failed: true });
	expect(saying()).toEqual(["finding"]);
	await f.reset();
	// What is closed, or stands there for some only, tells it where it can be seen.
	const fold: El = {
		type: "Fold",
		props: { title: "More" },
		children: ["nums"],
	};
	const some: El = {
		...chart,
		visible: { $state: "/data/bp_count/value", gt: 0 },
	};
	await open(pageOf({ some, fold, nums: numbers("watch") }, ["some", "fold"]));
	await watch({ failed: true });
	expect(saying()).toContain("fold");
	expect(part("some")?.querySelector(".space-copy")).toBeNull();
	await f.reset();
	await open(pageOf({ bp }));
	await watch({ failed: true });
	expect(f.find(".space-copy")).toBeNull();
});
