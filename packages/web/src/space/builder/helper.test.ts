import { expect, test } from "bun:test";
import {
	baseOf,
	planOf,
	wholeAnswer,
	world,
} from "../../testing/builder-told.ts";
import { checkDef } from "../definition.ts";
import type { El, SpaceDef } from "../types.ts";
import { addressed, comparedWith } from "./disclosure.ts";
import { draw } from "./draw.ts";
import { readTexts } from "./forms.ts";
import { instructionsFor } from "./instructions.ts";
import { outlined } from "./outline.ts";
import { messageOf } from "./prompt.ts";
import { readReply } from "./reply.ts";

const say = (s: string) => s;
function sheet(els: Record<string, El>): SpaceDef {
	return {
		v: 1,
		kinds: [
			{
				id: "job",
				name: "Job",
				show: "{title}",
				fields: [
					{ id: "title", name: "Task", type: "text" },
					{ id: "done", name: "Done", type: "check" },
					{
						id: "size",
						name: "Size",
						type: "number",
						min: 0,
						max: 30,
						step: 1,
					},
				],
			},
		],
		queries: {
			jobs: { from: "job", pick: "rows", days: 7, name: "Alias" },
			n: { from: "job", pick: "count" },
		},
		pages: [
			{
				id: "today",
				name: "Today",
				main: Object.keys(els).filter((id) => !id.startsWith("child")),
				side: [],
				els,
			},
		],
	};
}
const picture = (els: Record<string, El>) =>
	draw({ name: "Work", def: sheet(els), show: "today", notes: [], world, say })
		.svg;
const table: El = {
	type: "Table",
	props: { title: "Work", columns: ["title", "size"], queries: ["jobs"] },
};
const list: El = {
	type: "List",
	props: { title: "Queue", query: "jobs", text: "title", check: "done" },
};

test("a new table needs no reading line", () => {
	const def = sheet({ table });
	const read = (el: El) => readTexts("Work", { def, el }, undefined, {}, say);
	expect(read(table)).toEqual([]);
});
test("a new custom part summarizes all its readings by kind", () => {
	const def = sheet({ table });
	const el: El = { type: "Custom", props: { reads: ["jobs", "n"] } };
	expect(readTexts("Work", { def, el }, undefined, {}, say)).toEqual([
		"“Work” reads: Job",
	]);
});
test("one disclosure names the people, kind and fields, without row caps or order", () => {
	const next = sheet({ table });
	const live = structuredClone(next);
	live.queries.jobs!.days = 2;
	const lines = addressed(comparedWith(live, world, say)(next), ["Ann"]);
	expect(lines).toEqual([
		"Ann will also see: Job (Task, Size) · up to 7 days back",
	]);
});
test("more rows over the same week describes the increase, not just the unchanged week", () => {
	const next = sheet({ table });
	const live = structuredClone(next);
	live.queries.jobs!.limit = 1;
	const lines = addressed(comparedWith(live, world, say)(next), ["Ann"]);
	expect(lines).toEqual(["Ann will also see: Job (Task, Size) · more records"]);
});

test("a change of field is named once and a change of range alone has no second line", async () => {
	const live = sheet({ table });
	delete live.queries.n;
	const next = structuredClone(live);
	const lines = async () =>
		(await planOf(wholeAnswer(next, "today", { base: live }), baseOf(live)))
			.also.here;
	next.queries.jobs!.limit = 12;
	expect(await lines()).toEqual([
		"Going by other records or numbers than now: “Work”",
	]);
	delete next.queries.jobs!.limit;
	next.pages[0]!.els.table!.props.columns = ["title", "size", "done"];
	expect(await lines()).toEqual(["“Work” now reads: Job (Done)"]);
});
test("the host supplies the words to use, including the actual coordinator's display name", () => {
	const data = JSON.parse(
		messageOf({ request: "Please add a chart", world, talk: [] }, undefined, {
			messages: { Space: "Desk", Helper: "Maker" },
		}),
	);
	expect(data.words).toEqual({
		space: "Desk",
		helper: "Maker",
		coordinator: "Guide",
	});
	const builtIn = JSON.parse(
		messageOf({ request: "Chart", world, talk: [] }, undefined, {
			locale: "zh-TW",
		}),
	);
	expect(builtIn.words).toMatchObject({
		space: "\u7a7a\u9593",
		helper: "\u5c0f\u5e6b\u624b",
	});
	expect(instructionsFor(false)).toContain("Never put an id");
});
test("template and text paths use written numbers but a condition and progress use numbers", () => {
	const number = { $state: "/data/n/value" } as const;
	const def = sheet({
		label: {
			type: "Text",
			props: { text: { $template: "${/data/n/value} of ${/data/n/value}" } },
		},
		note: {
			type: "Notice",
			props: { text: number },
			visible: { ...number, gt: 0 },
		},
		badge: { type: "Badge", props: { text: "N: ${/data/n/value}" } },
		bar: { type: "Progress", props: { value: number, max: 9 } },
		box: {
			type: "Stack",
			props: {},
			repeat: { query: "jobs" },
			children: ["child"],
		},
		child: {
			type: "Text",
			props: { text: { $template: "${/data/jobs/row/value}" } },
		},
	});
	def.queries.jobs!.limit = 3;
	const answer = readReply(
		JSON.stringify(wholeAnswer(def, "today")),
		undefined,
	);
	if (answer.is !== "plan") throw Error("missing plan");
	expect(answer.plan.def.pages).toMatchObject([
		{
			els: {
				label: {
					props: { text: { $template: "${/data/n/text} of ${/data/n/text}" } },
				},
				note: {
					props: { text: { $state: "/data/n/text" } },
					visible: { ...number, gt: 0 },
				},
				badge: { props: { text: { $template: "N: ${/data/n/text}" } } },
				bar: { props: { value: number } },
				child: { props: { text: { $template: "${/data/jobs/row/text}" } } },
			},
		},
	]);
	expect(
		checkDef(answer.plan.def, undefined, { runner: false, sources: {} }),
	).toMatchObject({ ok: true });
});
test("conditional boxes get three titles and a remainder, not templates with holes", async () => {
	const els: Record<string, El> = {};
	for (let i = 1; i <= 5; i++) {
		els[`part${i}`] = {
			type: "Section",
			props: { title: `Batch ${i}` },
			children: [`child${i}`],
			visible: { $state: "/data/n/value", gt: 1 },
		};
		els[`child${i}`] = {
			type: "Text",
			props: { text: { $template: "Done: ${/data/n/text}" } },
		};
	}
	const def = sheet(els);
	delete def.queries.jobs;
	const plan = await planOf(wholeAnswer(def, "today"));
	expect(plan.drawing.parts.at(-1)).toBe(
		"Not always there: Batch 1, Batch 2, Batch 3 and 2 more",
	);
	expect(plan.also.here).toEqual([]);
	const base = structuredClone(def);
	for (const el of Object.values(base.pages[0]!.els)) delete el.visible;
	const next = await planOf(wholeAnswer(def, "today", { base }), baseOf(base));
	expect(next.also.here).toEqual([
		"Only there at times: “Batch 1”, “Batch 2”, “Batch 3” and 2 more",
	]);
});
test("a check field draws a square beside its label", () => {
	const svg = picture({
		form: { type: "Entry", props: { kinds: ["job"], title: "New" } },
	});
	expect(svg).toContain('width="12" height="12" rx="2" class="field"');
});
test("a week keeps seven bars even when the samples include both extremes", () => {
	const svg = picture({
		chart: { type: "Chart", props: { query: "jobs", form: "bars" } },
	});
	expect(svg.match(/rx="1" class="gold"/g)).toHaveLength(7);
});
test("list samples are numbered after the field", () => {
	const svg = picture({ list });
	for (const n of [1, 2, 3]) expect(svg).toContain(`>Task ${n}<`);
});
test("a small goal or limit also guides the samples in the nearby table", () => {
	for (const mark of [
		{ form: "bars", goal: 3 },
		{ form: "line", limit: [3] },
	]) {
		const svg = picture({
			table,
			chart: { type: "Chart", props: { query: "jobs", ...mark } },
		});
		const sizes = [...svg.matchAll(/>(\d+)<\/text>/g)].map((m) => Number(m[1]));
		expect(sizes).toHaveLength(3);
		for (const size of sizes) expect(Math.abs(size - 3)).toBeLessThanOrEqual(2);
	}
});
test("dial labels and keys sit on clear ground above the dashed strokes", () => {
	const svg = outlined(
		[
			{ text: [1, 45], say: "9" },
			{ text: [44, 45], say: "3" },
			{ text: [33, 93], say: "High" },
			{ circle: [25, 44, 22] },
			{ line: [10, 92, 90, 92] },
		],
		0,
		0,
		158,
		140,
	);
	expect(svg.lastIndexOf('class="rough"')).toBeLessThan(svg.indexOf("<text"));
	expect(svg.match(/class="box"/g)).toHaveLength(3);
});
test("a dial and its labels use the same units even in a tall or wide box", () => {
	for (const [w, h] of [
		[160, 380],
		[320, 160],
	] as const) {
		const svg = outlined(
			[
				{ circle: [50, 50, 20] },
				{ text: [50, 30], say: "12" },
				{ text: [50, 70], say: "6" },
				{ line: [30, 50, 50, 30] },
			],
			0,
			0,
			w,
			h,
		);
		expect(svg).toContain(`cx="${w / 2}" cy="${h / 2}" r="32"`);
		expect(svg).toContain(`y="${h / 2 - 32}" class="key">12`);
		expect(svg).toContain(`y="${h / 2 + 32}" class="key">6`);
		expect(svg).toContain(`M${w / 2 - 32} ${h / 2}L${w / 2} ${h / 2 - 32}`);
	}
	expect(instructionsFor(true)).toContain("square");
});
test("the owner sees a field named like its kind only once, without a latest-record suffix", () => {
	const old: El = { type: "Numbers", props: { lead: "n", rest: ["recent"] } };
	const el: El = { type: "Numbers", props: { lead: "n", rest: [] } };
	const def = sheet({ old });
	def.kinds[0]!.fields[2]!.name = "Job";
	def.kinds[0]!.show = "{size}";
	def.queries.recent = { from: "job", pick: "last" };
	expect(readTexts("Count", { el, def }, { el: old, def }, {}, say)).toEqual([
		"“Count” does not read any more: Job",
	]);
	const live = sheet({ el });
	const shared = () => addressed(comparedWith(live, world, say)(def), ["Lee"]);
	expect(shared()[0]).toContain("Job (Size (now Job)) · latest record");
	live.kinds = def.kinds;
	expect(shared()[0]).toContain("Job (Job) · latest record");
});
test("a line crosses its limit even when several samples share the highest value", () => {
	const svg = picture({
		chart: {
			type: "Chart",
			props: { query: "jobs", form: "line", limit: [3] },
		},
	});
	expect(svg).toContain('class="red"');
});
test("a goal has a sample above it even in a two-day chart", () => {
	const def = sheet({
		chart: { type: "Chart", props: { query: "jobs", form: "bars", goal: 3 } },
	});
	def.queries.jobs!.days = 2;
	const { svg } = draw({
		name: "Work",
		def,
		show: "today",
		notes: [],
		world,
		say,
	});
	const goal = Number(/M[\d.]+ ([\d.]+)L[^"]+" class="dash"/.exec(svg)?.[1]);
	const bars = [
		...svg.matchAll(/<rect x="[\d.]+" y="([\d.]+)"[^>]+class="gold"/g),
	].map((m) => Number(m[1]));
	expect(Math.min(...bars)).toBeLessThan(goal);
});
test("only the first drawing omits empty-state hints, not filters or a real threshold", () => {
	const total = "/data/n/value";
	const def = sheet({
		box: {
			type: "Section",
			props: { title: "Overview" },
			children: ["child"],
			visible: { $state: total, gt: 0 },
		},
		child: {
			type: "Progress",
			props: { label: "Progress", value: { $state: total } },
		},
		first: {
			type: "Notice",
			props: { title: "Start", text: "Add a job" },
			visible: { $state: total, eq: 0 },
		},
		busy: {
			type: "Notice",
			props: { title: "Busy", text: "Take a break" },
			visible: { $state: total, gt: 3 },
		},
		open: {
			type: "Text",
			props: { title: "Pending", text: "Please check" },
			visible: { $state: "/data/open/value", gt: 0 },
		},
	});
	def.queries.open = {
		from: "job",
		pick: "count",
		all: [{ f: "done", op: "eq", v: false }],
	};
	const picture = { name: "Work", def, show: "today", notes: [], world, say };
	expect(draw(picture).parts.at(-1)).toBe("Not always there: Busy, Pending");
	expect(draw({ ...picture, base: def }).parts.at(-1)).toBe(
		"Not always there: Overview, Progress, Start and 2 more",
	);
});

test("unknown group counts call for a filtered list and explicit assumptions", () => {
	for (const checker of [true, false]) {
		const instructions = instructionsFor(checker);
		expect(instructions).toContain("one List");
		expect(instructions).toContain("assumptions in `will`");
	}
});
