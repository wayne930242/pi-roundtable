import { describe, expect, test } from "bun:test";
import { health, healthHost } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { Page, SpaceDef } from "../types.ts";
import { type Drawing, draw } from "./draw.ts";
import { inkOf } from "./look.ts";
import { fits } from "./widths.ts";

const drawn = (def: SpaceDef, show: string, more: Partial<Drawing> = {}) =>
	draw({
		name: "Health",
		def,
		show,
		notes: [],
		world: { sources: healthHost.sources ?? {}, schedules: [] },
		say: (words) => words,
		...more,
	});

/** Reads the picture mark by mark: only these, each with numbers and names of our own, and closed. */
function wordsIn(svg: string): string[] {
	const words: string[] = [];
	const open: string[] = [];
	const style = /<style>[^<]*<\/style>/.exec(svg)?.[0] ?? "";
	expect(style).not.toMatch(/url|import|@/);
	const marks = svg.replace(style, "");
	const tag =
		/<(\/?)([a-zA-Z]+)((?: [a-zA-Z-]+(?::[a-z]+)?="[^"<&]*")*)(\/?)>/y;
	for (let at = 0; at < marks.length; ) {
		tag.lastIndex = at;
		const found = tag.exec(marks);
		if (!found) {
			const text = /[^<]+/y;
			text.lastIndex = at;
			const [said = ""] = text.exec(marks) ?? [];
			expect(open.at(-1)).toBe("text");
			expect(said).toMatch(/^(?:[^<>&"']|&(?:amp|lt|gt|quot|#39);)+$/);
			words.push(said);
			at += said.length;
			continue;
		}
		const [whole, end, name = "", attributes = "", alone] = found;
		expect([
			"svg",
			"g",
			"rect",
			"circle",
			"path",
			"polyline",
			"text",
		]).toContain(name);
		for (const [, key, value = ""] of attributes.matchAll(
			/ ([\w:-]+)="([^"]*)"/g,
		)) {
			const allowed: Record<string, RegExp> = {
				xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/,
				class: /^[a-z]*$/,
				"text-anchor": /^(middle|end)$/,
			};
			expect({ key, value }).toEqual({
				key,
				value: expect.stringMatching(
					allowed[key ?? ""] ?? /^[ML0-9., -]+$/,
				) as never,
			});
			expect(key).toMatch(
				/^(xmlns|viewBox|width|height|x|y|r|cx|cy|rx|d|points|class|text-anchor)$/,
			);
		}
		if (end) expect(open.pop()).toBe(name);
		else if (!alone) open.push(name);
		at += whole.length;
	}
	expect(open).toEqual([]);
	return words;
}

describe("the drawing", () => {
	test("shows every page of every part as shapes, numbers and escaped words, and nothing else", () => {
		for (const def of [health, reading])
			for (const page of def.pages) {
				const { svg, width, height, parts } = drawn(def, page.id);
				wordsIn(svg);
				expect(svg).toStartWith(
					`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"`,
				);
				expect(svg).not.toMatch(/NaN|undefined|Infinity/);
				expect(parts.length).toBeGreaterThan(0);
			}
	});

	test("words that look like markup stay words", () => {
		const evil = `</text><script href='x'>&"\u0001]]><image/>`;
		const def = structuredClone(health);
		const [page] = def.pages as [Page];
		page.name = evil;
		for (const el of Object.values(page.els)) {
			const props = el.props as Record<string, unknown>;
			for (const key of ["title", "label", "about", "text"])
				if (typeof props[key] === "string") props[key] = evil;
		}
		for (const kind of def.kinds) {
			kind.name = evil;
			for (const field of kind.fields) field.name = evil;
		}
		const { svg } = drawn(def, page.id, {
			name: evil,
			notes: [{ el: page.main[0] ?? "", lines: [evil, evil] }],
		});
		expect(wordsIn(svg).join()).toContain(
			"&lt;/text&gt;&lt;script href=&#39;x",
		);
	});

	test("draws what changed in ink and the rest pale, and names it", () => {
		const [today] = health.pages as [Page];
		const def = structuredClone(health);
		const entry = def.pages[0]?.els.entry;
		if (entry) entry.props.title = "Another title";
		const changed = drawn(def, today.id, { base: health });
		expect(changed.fresh).toEqual(["entry"]);
		expect(changed.svg).toContain('<g class="old">');
		// A part is another one when what it reads is asked otherwise.
		const asked = structuredClone(health);
		const query = asked.queries.sleep_7;
		if (query) query.days = 14;
		expect(
			drawn(asked, today.id, { base: health }).fresh.length,
		).toBeGreaterThan(0);
		// So is one whose days are chosen by other records.
		const days = structuredClone(health);
		const { hrv_short } = days.queries;
		if (hrv_short?.onDays)
			hrv_short.onDays.all = [{ f: "value", op: "lt", v: 1 }];
		expect(drawn(days, "trend", { base: health }).fresh).toEqual(["finding"]);
		// And one that goes by a kind for its days alone, once that kind changes.
		const byKind = structuredClone(health);
		if (byKind.queries.hrv_short)
			byKind.queries.hrv_short.onDays = {
				from: "kg",
				all: [{ f: "kg", op: "gt", v: 1 }],
			};
		const heavier = structuredClone(byKind);
		const [, kg] = heavier.kinds;
		if (kg) kg.name = "Mass";
		expect(drawn(heavier, "trend", { base: byKind }).fresh).toEqual([
			"finding",
		]);
		expect(drawn(health, today.id).svg).not.toContain('class="old"');
		expect(drawn(health, today.id).fresh.toSorted()).toEqual(
			Object.keys(today.els).toSorted(),
		);
	});

	test("nothing is in ink where nothing is new, the heading of a group neither", () => {
		const inked = (svg: string) =>
			wordsIn(svg.replace(/<g class="old">.*?<\/g>/g, ""));
		for (const def of [health, reading])
			for (const page of def.pages) {
				const same = drawn(def, page.id, { base: def });
				expect(same.fresh).toEqual([]);
				expect(inked(same.svg)).toEqual([]);
			}
		const def = structuredClone(reading);
		const [now] = def.pages as [Page];
		now.main.push("more");
		now.els.more = { type: "Text", props: { text: "MORE" } };
		expect(inked(drawn(def, "now", { base: reading }).svg)).toEqual(["MORE"]);
		const { top } = now.els;
		if (top) top.props.title = "TITLED";
		now.name = "RENAMED";
		expect(inked(drawn(def, "now", { base: reading }).svg)).toEqual([
			"RENAMED",
			"TITLED",
			"MORE",
		]);
	});

	test("a form whose kind has other fields is in ink, a table that reads as before is not", () => {
		const def = structuredClone(health);
		const [bp] = def.kinds;
		bp?.fields.push({
			id: "pulse",
			name: "PULSE",
			type: "number",
			optional: true,
		});
		const { fresh, svg } = drawn(def, "bp", { base: health });
		expect(fresh).toEqual(["bp_entry"]);
		const pale = [...svg.matchAll(/<g class="old">(.*?)<\/g>/g)].join();
		expect(svg).toContain("PULSE");
		expect(pale).not.toContain("PULSE");
		expect(drawn(def, "log", { base: health }).fresh).toEqual([]);
	});

	test("a part he would not see is not drawn, and what is folded away is named", () => {
		const text = (words: string, more: object = {}) => ({
			type: "Text" as const,
			props: { text: words },
			...more,
		});
		const els: Page["els"] = {
			ghost: {
				type: "Notice",
				props: { text: "GHOST" },
				visible: { $state: "/me/owner", eq: false },
			},
			mine: text("MINE", { visible: { $state: "/me/owner", eq: true } }),
			many: text("MANY", { visible: { $state: "/data/count/value", gt: 0 } }),
			none: text("NONE", { visible: { $state: "/data/count/value", lt: 1 } }),
			unset: text("UNSET", { visible: { $state: "/ui/all", eq: true } }),
			sheet: {
				type: "Dialog",
				props: { label: "OPEN", title: "SHEET" },
				children: ["box"],
			},
			box: { type: "Stack", props: {}, children: ["form", "plain"] },
			form: { type: "Entry", props: { title: "FORM", kinds: ["run"] } },
			plain: { type: "Table", props: { queries: ["runs"], columns: ["when"] } },
			tabs: {
				type: "Tabs",
				props: { names: ["One", "Two", "Three"] },
				children: ["one", "two", "three"],
			},
			one: text("FIRST"),
			two: text("SECOND"),
			three: { type: "Badge", props: { text: "THIRD" } },
			fold: {
				type: "Fold",
				props: { title: "FOLD" },
				children: ["bar", "secret"],
			},
			bar: {
				type: "Progress",
				props: { value: { $state: "/data/count/value" } },
			},
			secret: text("SECRET", { visible: { $state: "/me/owner", eq: false } }),
			unfolded: {
				type: "Fold",
				props: { title: "WIDE", open: true },
				children: ["inside"],
			},
			inside: text("INSIDE"),
			rows: {
				type: "Stack",
				props: {},
				repeat: { query: "runs" },
				children: ["long", "never"],
			},
			long: text("LONG", { visible: { $state: "/data/runs/row/km", gt: 1 } }),
			never: text("NEVER", {
				visible: { $state: "/data/runs/row/km", gt: 5000 },
			}),
		};
		const def: SpaceDef = {
			v: 1,
			kinds: [
				{
					id: "run",
					name: "Run",
					show: "{km}",
					fields: [{ id: "km", name: "Km", type: "number", min: 2, max: 300 }],
				},
			],
			queries: {
				count: { name: "HOW MANY", from: "run", pick: "count" },
				runs: { name: "EVERY RUN", from: "run", pick: "rows", limit: 5 },
			},
			pages: [
				{
					id: "p",
					name: "P",
					main: ["ghost", "mine", "many", "none", "unset", "sheet"],
					side: ["tabs", "fold", "unfolded", "rows"],
					els,
				},
			],
		};
		const { svg, parts } = drawn(def, "p");
		const words = wordsIn(svg);
		for (const seen of ["MINE", "MANY", "OPEN", "FIRST", "FOLD", "INSIDE"])
			expect(words).toContain(seen);
		expect(words.filter((one) => one === "LONG")).toHaveLength(3);
		const drawnParts = words.slice(
			0,
			words.findIndex((one) => one.startsWith("Not always")),
		);
		for (const hidden of ["GHOST", "NONE", "UNSET", "SECRET", "NEVER"])
			expect(drawnParts).not.toContain(hidden);
		const said = words.join(" ");
		expect(said).toContain("Also inside: FORM, EVERY RUN");
		expect(said).toContain("Also inside: SECOND, THIRD");
		expect(said).toContain("Also inside: HOW MANY");
		expect(said).toMatch(
			/Not always there: GHOST, MANY, NONE, ?UNSET, ?SECRET, ?LONG, ?NEVER/,
		);
		// Those who hear the drawing are told of the same parts, titled or not.
		expect(parts).toEqual([
			"MINE",
			"MANY",
			"SHEET",
			"FORM",
			"EVERY RUN",
			"FIRST",
			"SECOND",
			"THIRD",
			"FOLD",
			"HOW MANY",
			"WIDE",
			"INSIDE",
			"LONG",
			"Not always there: GHOST, MANY, NONE, UNSET, SECRET, LONG, NEVER",
		]);
	});

	test("what is not always there is named pale, unless some of it is new", () => {
		const def = structuredClone(health);
		const [today] = def.pages as [Page];
		const { recovery } = today.els;
		if (recovery) recovery.visible = { $state: "/data/bp_count/value", lt: 9 };
		const line = (now: SpaceDef) => {
			const { svg } = drawn(now, today.id, { base: def });
			expect(wordsIn(svg).join(" ")).toContain("Not always there");
			return wordsIn(inkOf(svg)).join(" ").includes("Not always there");
		};
		expect(line(def)).toBe(false);
		const next = structuredClone(def);
		const [page] = next.pages as [Page];
		page.els.entry = { ...page.els.entry, visible: recovery?.visible } as never;
		expect(line(next)).toBe(true);
	});

	test("a sheet, a fold or a later tab with something new in it is in ink", () => {
		const page = (words: string): SpaceDef => ({
			v: 1,
			kinds: [],
			queries: {},
			pages: [
				{
					id: "p",
					name: "P",
					main: ["sheet", "tabs", "last"],
					side: [],
					els: {
						sheet: {
							type: "Dialog",
							props: { label: "OPEN", title: "SHEET" },
							children: ["in_sheet"],
						},
						in_sheet: { type: "Text", props: { text: words } },
						tabs: {
							type: "Tabs",
							props: { names: ["One", "Two"] },
							children: ["one", "two"],
						},
						one: { type: "Text", props: { text: "FIRST" } },
						two: { type: "Text", props: { text: "SECOND" } },
						last: { type: "Text", props: { text: "LAST" } },
					},
				},
			],
		});
		const paleIn = (def: SpaceDef, base: SpaceDef) =>
			[
				...drawn(def, "p", { base }).svg.matchAll(/<g class="old">(.*?)<\/g>/g),
			].join();
		const changed = paleIn(page("NEW"), page("OLD"));
		expect(changed).not.toContain("NEW");
		expect(changed).not.toContain("OPEN");
		expect(changed).toContain("SECOND");
		const other = page("OLD");
		const last = other.pages[0]?.els.last;
		if (last) last.props.text = "ANOTHER";
		expect(paleIn(other, page("OLD"))).toContain("OPEN");
	});

	test("remarks stand beside their part and never over each other", () => {
		const [today] = health.pages as [Page];
		const { svg, height } = drawn(health, today.id, {
			notes: Object.keys(today.els).map((el) => ({
				el,
				lines: ["one", "two"],
			})),
		});
		const at = [...svg.matchAll(/y="([\d.]+)" class="n"/g)].map(([, y]) =>
			Number(y),
		);
		expect(at).toHaveLength(Object.keys(today.els).length * 2);
		for (const [index, y] of at.entries())
			if (index > 0)
				expect(y - (at[index - 1] ?? 0)).toBeGreaterThanOrEqual(16);
		expect(height).toBeGreaterThan(at.at(-1) ?? 0);
	});

	test("a page of many parts is cut, not endless", () => {
		const def = structuredClone(health);
		const [page] = def.pages as [Page];
		const [first = ""] = page.side;
		const el = page.els[first];
		if (!el) throw new Error("no part to repeat");
		for (let n = 0; n < 70; n++) {
			page.els[`more_${n}`] = el;
			page.side.push(`more_${n}`);
		}
		expect(drawn(def, page.id).height).toBeLessThan(2200);
	});
});

test("a remark is as wide as eight Chinese characters or about sixteen letters", () => {
	expect(fits("\u5b57".repeat(8), 8)).toBe(true);
	expect(fits("\u5b57".repeat(9), 8)).toBe(false);
	expect(fits("average per week", 8)).toBe(true);
	expect(fits("the average of one whole week", 8)).toBe(false);
});
