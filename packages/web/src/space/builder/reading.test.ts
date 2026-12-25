import { expect, test } from "bun:test";
import { balcony } from "../../../scripts/fixture-balcony.ts";
import { baseOf, planOf, wholeAnswer } from "../../testing/builder-told.ts";
import { sharedView } from "../shared-view.ts";
import type { Kind, SpaceDef } from "../types.ts";
import { readTexts } from "./forms.ts";
import { untried } from "./untried.ts";

const diary: Kind = {
	id: "diary",
	name: "Diary",
	show: "{words}",
	fields: [{ id: "words", name: "Words", type: "text" }],
};
const arranged = () => {
	const def = structuredClone(balcony);
	const page = def.pages[0]!;
	const part = page.els.plan!;
	const kind = def.kinds[0]!;
	const query = def.queries.waters!;
	def.kinds.push(structuredClone(diary));
	page.els.box = {
		type: "Stack",
		props: {},
		children: ["plan"],
		visible: { $state: "/data/week/value", gt: 0 },
	};
	page.main = ["box"];
	return { def, page, part, kind, query };
};

test("an identical shared view does not exempt a change to the owner's query from trial", () => {
	const live = structuredClone(balcony);
	const next = structuredClone(balcony);
	const waters = next.queries.waters;
	if (!waters) throw new Error("no waters");
	waters.limit = 30;
	expect(sharedView(next).def).toEqual(sharedView(live).def);
	expect(untried(next, live).map(({ el }) => el)).toEqual(["plan"]);
});

test("every input to a part, its own place and its parents' conditions belong to the check", () => {
	const live = arranged().def;
	const missed: string[] = [];
	const changed = (
		name: string,
		edit: (one: ReturnType<typeof arranged>) => void,
	) => {
		const one = arranged();
		edit(one);
		if (!untried(one.def, live).some(({ el }) => el === "plan"))
			missed.push(name);
	};
	for (const [field, value] of Object.entries({
		name: "Name",
		from: "diary",
		pick: "last",
		of: "litres",
		days: 3,
		all: [{ f: "litres", op: "gt", v: 2 }],
		any: [{ f: "pot", op: "eq", v: "x" }],
		onDays: { from: "diary", all: [] },
		order: "old",
		limit: 1,
	}))
		changed(field, ({ query }) => Object.assign(query, { [field]: value }));
	for (const [field, value] of Object.entries({
		title: "Another",
		code: "b".repeat(64),
		height: 400,
		reads: ["week"],
		adds: ["diary"],
		changes: [],
	}))
		changed(field, ({ part }) => Object.assign(part.props, { [field]: value }));
	changed("retired write field", ({ kind, part }) => {
		part.props.reads = [];
		kind.fields[2]!.retired = true;
	});
	changed("kind", ({ kind }) => {
		kind.show = "{pot}";
	});
	changed("added field", ({ kind }) =>
		kind.fields.push({ id: "new", name: "New", type: "text" }),
	);
	changed("page", ({ page }) => {
		page.id = "other";
	});
	changed("column", ({ page }) => {
		page.main = [];
		page.side.unshift("box");
	});
	changed("index", ({ page }) => {
		page.main.unshift("log");
	});
	changed("visibility", ({ part }) => {
		part.visible = { $state: "/me/owner", eq: true };
	});
	changed("parent", ({ page }) => {
		delete page.els.box!.visible;
	});
	changed("parent query", ({ def }) => {
		def.queries.week!.days = 5;
	});
	expect(missed).toEqual([]);
});

test("write-only and read-only kinds count too, but unrelated growth does not", () => {
	for (const use of ["reads", "adds", "changes"]) {
		const { def, part } = arranged();
		Object.assign(part.props, {
			reads: [],
			adds: [],
			changes: [],
			[use]: [use === "reads" ? "waters" : "water"],
		});
		delete def.pages[0]!.els.box!.visible;
		const next = structuredClone(def);
		next.kinds[0]!.fields[2]!.retired = true;
		expect(untried(next, def)).toHaveLength(1);
	}
	const extra = structuredClone(balcony);
	extra.kinds.push(diary);
	extra.pages.push({ id: "two", name: "Two", main: [], side: [], els: {} });
	expect(untried(extra, balcony)).toEqual([]);
});

test("the plan names both kinds even if the query name stays the same", async () => {
	const live = structuredClone(balcony);
	live.kinds.push(diary);
	live.pages[0]!.els.log!.props.columns = ["when", "text"];
	const next = structuredClone(live);
	delete next.pages[0]!.els.plan!.props.code;
	next.queries.waters = {
		from: "diary",
		name: live.kinds[0]!.name,
		pick: "rows",
		limit: 50,
	};
	const plan = await planOf(
		wholeAnswer(next, "pots", { base: live }),
		baseOf(live),
		true,
	);
	const title = live.pages[0]!.els.plan!.props.title;
	expect(plan.also.here).toContain(
		`“${title}” now reads: Diary · Words · up to 50 records, all dates, newest first`,
	);
	expect(plan.also.here).toContain(
		`“${title}” does not read any more: ${live.kinds[0]!.name} · ${live.kinds[0]!.fields.map((f) => f.name).join(", ")} · up to 60 records, all dates, newest first`,
	);
	expect(
		plan.also.here.filter((line) => line.includes("Diary")).length,
	).toBeGreaterThan(1);
});

test("a different field or a host series is named, not the query's alias", () => {
	const now = arranged();
	const was = arranged();
	const tell = () =>
		readTexts(
			"Map",
			{ el: now.part, def: now.def },
			{ el: was.part, def: was.def },
			{ watch: { name: "Watch", series: { pulse: { name: "Pulse" } } } },
			(s) => s,
		).join(" ");
	now.kind.fields[2]!.retired = true;
	expect(tell()).toContain(was.kind.fields[2]!.name);
	now.query.from = "source:watch.pulse";
	now.query.name = "Not the name";
	expect(tell()).toContain("Watch");
	expect(tell()).toContain("Pulse");
});

test("a new reading names its kind even when the query alias names another one", () => {
	const now = arranged();
	now.query.name = "Flowers";
	now.query.from = "diary";
	const lines = readTexts(
		"Map",
		{ el: now.part, def: now.def },
		undefined,
		{},
		(s) => s,
	);
	expect(lines.join(" ")).toContain("Diary");
});

test("a filter the owner alone can set is named for the part, not disclosed to readers", () => {
	const { def, page } = arranged();
	page.els.pick = {
		type: "NumberField",
		props: { at: "/ui/min", label: "Minimum" },
		visible: { $state: "/me/owner", eq: true },
	};
	const table = {
		type: "Table" as const,
		props: {
			queries: ["waters"],
			columns: ["when"],
			where: [{ f: "litres", op: "gte", at: "/ui/min" }],
		},
	};
	page.els = { pick: page.els.pick, table };
	page.main = ["pick", "table"];
	page.side = [];
	expect(sharedView(def).def.pages[0]?.els.table?.props.where).toBeUndefined();
	const said = readTexts("Log", { el: table, def }, undefined, {}, (s) => s);
	const field = def.kinds[0]?.fields.find(({ id }) => id === "litres");
	if (!field) throw new Error("no litres");
	expect(said.join()).toContain(field.name);
});

test("when only the filter changes, name the fields involved", () => {
	const now = arranged(),
		was = arranged();
	now.query.all = [{ f: "note", op: "eq", v: "Morning" }];
	const lines = readTexts(
		"Map",
		{ el: now.part, def: now.def },
		{ el: was.part, def: was.def },
		{},
		(s) => s,
	);
	expect(lines.join(" ")).toContain(now.kind.fields[2]!.name);
});
