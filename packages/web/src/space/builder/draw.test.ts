import { describe, expect, test } from "bun:test";
import { health, healthHost } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { Page, SpaceDef } from "../types.ts";
import { type Drawing, draw } from "./draw.ts";
import { fits } from "./widths.ts";

const drawn = (def: SpaceDef, show: string, more: Partial<Drawing> = {}) =>
	draw({
		name: "Health",
		def,
		show,
		notes: [],
		world: { sources: healthHost.sources ?? {}, knights: [], schedules: [] },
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
		// With nothing to point at, the page is drawn in full.
		const same = drawn(health, today.id, { base: health });
		expect(same.fresh).toEqual([]);
		expect(same.svg).not.toContain('class="old"');
		expect(drawn(health, today.id).fresh.toSorted()).toEqual(
			Object.keys(today.els).toSorted(),
		);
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
	expect(fits("average of a week", 8)).toBe(true);
	expect(fits("the average of one whole week", 8)).toBe(false);
});
