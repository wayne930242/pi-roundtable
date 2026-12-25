import { describe, expect, test } from "bun:test";
import { balcony } from "../../../scripts/fixture-balcony.ts";
import { baseOf, planOf, wholeAnswer } from "../../testing/builder-told.ts";
import type { SpaceDef } from "../types.ts";
import { seenOf, toldTurn } from "./plan.ts";
import { UNWRITTEN } from "./reply.ts";

type Loose = Record<string, unknown>;
const TITLE = "Which pot";
const custom = { plan: { does: "Four pots in a row." } };
/** The balcony with other props in its part; `code` is not an answer's to give. */
const having = (props: Loose, { keepCode = false } = {}): SpaceDef => {
	const def = structuredClone(balcony);
	const part = def.pages[0]?.els.plan;
	if (!part) throw new Error("the balcony has a part");
	const { code, ...rest } = part.props;
	part.props = { ...rest, title: TITLE, ...props, ...(keepCode && { code }) };
	return def;
};
const live = having({}, { keepCode: true });
const water = balcony.kinds[0]!;
const rows = `${water.name} · ${water.fields.map((f) => f.name).join(", ")} · up to 60 records, all dates, newest first`;
const planned = (def: SpaceDef, base?: SpaceDef, more: object = { custom }) =>
	planOf(
		{ ...wholeAnswer(def, "pots", base && { base }), ...more },
		base && baseOf(base),
		true,
	);

describe("a plan with a custom part", () => {
	test("tells what a new one reads and records, also on the page that is drawn", async () => {
		const { also, custom: briefs, sketched, def } = await planned(having({}));
		expect(also.here).toEqual([
			`“${TITLE}” records: “${balcony.kinds[0]?.name}”`,
			`“${TITLE}” reads: ${rows}`,
		]);
		expect(briefs).toEqual(custom);
		expect(sketched).toEqual({ drawn: true, parts: [TITLE] });
		expect(def.pages[0]?.els.plan?.props.code).toBe(UNWRITTEN);
	});
	test("only a custom part that adds makes this an entry page for another person", async () => {
		expect((await planned(having({}))).entry).toBe(true);
		expect((await planned(having({ adds: undefined }))).entry).toBe(false);
	});
	test("tells that an old one changes when its code alone is new", async () => {
		const { also, sketched } = await planned(having({}), live);
		expect(also.here).toEqual([`Changed as well: “${TITLE}”`]);
		expect(sketched).toEqual({ drawn: true, parts: [TITLE] });
	});
	test("tells what an old one reads and records more, and less", async () => {
		const more = await planned(having({ reads: ["waters", "week"] }), live);
		expect(more.also.here).toContain(
			`“${TITLE}” now reads: ${water.name} · ${water.fields[1]?.name} · sum, last 7 days`,
		);
		const less = await planned(
			having({ reads: [], adds: undefined, changes: undefined }),
			live,
		);
		const kind = balcony.kinds[0]?.name;
		expect(less.also.here).toContain(
			`“${TITLE}” does not record any more: “${kind}”`,
		);
		expect(less.also.here).toContain(
			`“${TITLE}” does not read any more: ${rows}`,
		);
	});
	test("sketches it without a word of its code, and says so of one that stays", async () => {
		const beside = structuredClone(live);
		const page = beside.pages[0];
		if (!page) throw new Error("the balcony has a page");
		page.main.push("words");
		page.els.words = { type: "Text", props: { text: "Water early" } };
		const { sketched, custom: briefs } = await planned(beside, live, {});
		expect(sketched).toEqual({ drawn: true, parts: [] });
		expect(briefs).toBeUndefined();
	});
	test("gives the page of the talk what it needs to say so", async () => {
		const plan = await planned(having({}));
		const row = {
			id: "p",
			space: null,
			at: new Date(0),
			kind: "plan" as const,
			state: "open" as const,
			base: null,
			step: null,
			why: null,
			cur: null,
			body: { text: "", plan },
		};
		expect(seenOf(row).state).toBe("open");
		const turn = toldTurn(row, { zone: "UTC", people: [] });
		expect(turn).toMatchObject({
			custom: { drawn: true, parts: [TITLE] },
		});
		// What the part is to do goes to the model alone.
		expect(JSON.stringify(turn)).not.toContain("Four pots");
	});
	test("draws the outline it was given, dashed and at most so much of it", async () => {
		const outline = [
			{ rect: [0, 0, 50, 50] },
			{ circle: [75, 25, 10] },
			{ line: [0, 90, 100, 90] },
			{ text: [5, 80], say: "<Pots>" },
		];
		const with_ = (outline: unknown) =>
			planned(having({}), undefined, {
				custom: { plan: { ...custom.plan, outline } },
			});
		const { drawing } = await with_(outline);
		const plain = await planned(having({}));
		expect(drawing.svg.match(/class="rough"/g)?.length).toBe(
			(plain.drawing.svg.match(/class="rough"/g)?.length ?? 0) + 3,
		);
		expect(drawing.svg).toContain("&lt;Pots&gt;");
		for (const wrong of [
			Array(41).fill(outline[0]),
			[{ rect: [0, 0, 500, 10] }],
			[{ path: "M0 0" }],
		])
			await expect(with_(wrong)).rejects.toThrow("outline");
	});
});
