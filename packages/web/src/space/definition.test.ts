import { describe, expect, test } from "bun:test";
import { evaluateStaticSpec, type ResolvedNode } from "@json-render/core";
import { PARTS, PRESSES } from "./catalog.ts";
import { checkDef } from "./definition.ts";
import { health, healthHost } from "./example/health.ts";
import { type Bad, type Loose, refused, wrong } from "./fixtures/bad.ts";
import { reading, readingHost } from "./fixtures/defs/every-part.ts";
import { defs } from "./fixtures/defs/index.ts";
import { forgetful } from "./fixtures/forgetful.ts";
import { LIMITS } from "./limits.ts";
import { RENDER_LIMITS, spaceCatalog, toRender } from "./render-spec.ts";
import { renderFaults } from "./rules/render.ts";
import { sampleState } from "./sample.ts";
import type { CheckOptions, PartType, Press, SpaceDef } from "./types.ts";

const check = (
	input: unknown,
	host: CheckOptions = readingHost,
	previous?: SpaceDef,
) => checkDef(input, previous, host);
const faultsOf = (...args: Parameters<typeof check>) => {
	const checked = check(...args);
	return checked.ok ? [] : checked.faults.map(({ code, path }) => [code, path]);
};
const changed = (change: (def: Loose) => unknown): unknown => {
	const def = structuredClone(reading);
	return change(def) ?? def;
};

describe("a good definition", () => {
	for (const [name, { def, host }] of Object.entries(defs)) {
		test(`${name} passes and comes back as a value of its own`, () => {
			const checked = check(JSON.parse(JSON.stringify(def)), host);
			expect(checked).toEqual({ ok: true, def });
			expect(checked.ok && checked.def.pages).not.toBe(def.pages);
		});

		for (const page of def.pages)
			test(`${name}: the renderer draws ${page.id}, empty and with samples`, () => {
				const spec = toRender(def, page.id);
				for (const empty of [true, false])
					expect(
						renderFaults(
							spec,
							sampleState(def, { empty, sources: host.sources }),
						),
					).toEqual([]);
			});
	}

	const draw = (def: SpaceDef, page: string, empty: boolean) => {
		const drawn = evaluateStaticSpec(toRender(def, page), {
			state: { ...sampleState(def, { empty }) },
			catalog: spaceCatalog,
			clientFeatures: "strip",
			...RENDER_LIMITS,
		});
		const all = new Map<string, Record<string, unknown>[]>();
		const walk = (node: ResolvedNode) => {
			if (node.status === "error") throw new Error(node.issue.message);
			all.set(node.elementKey, [
				...(all.get(node.elementKey) ?? []),
				node.props,
			]);
			node.children?.forEach(walk);
			Object.values(node.slots ?? {})
				.flat()
				.forEach(walk);
		};
		if (drawn.status === "ok" && drawn.root) walk(drawn.root);
		return all;
	};

	test("a sentence quotes the answers as they are written", () => {
		const said = (empty: boolean) =>
			`${draw(health, "trend", empty).get("finding")?.[0]?.text}`;
		expect(said(false)).toMatch(/ \d+ .* \d+(\.\d)? .* \d+(\.\d)? /);
		expect(said(true)).toMatch(/ 0 .* — .* — /);
	});

	test("a repeat draws its children for each row, with that row's values", () => {
		const drawn = draw(reading, "now", false);
		const names = drawn.get("card_name") ?? [];
		expect(names).toHaveLength(14);
		expect(names[0]?.text).toMatch(/^.+, 1\/31 07:20$/);
		expect(new Set(names.map((props) => props.text)).size).toBe(14);
		// A note stands only on the long book, a mood only where it is not "no".
		expect(drawn.get("card_note")).toHaveLength(
			(drawn.get("card_way") ?? []).filter(
				(props) => Number(props.value) >= 600,
			).length,
		);
		expect(drawn.get("card_mood")?.map((props) => props.text)).not.toContain(
			"no",
		);
		expect(draw(reading, "now", true).has("card_name")).toBe(false);
	});

	test("a notice counts records and goes away with them", () => {
		expect(draw(reading, "now", false).get("left")?.[0]?.text).toMatch(
			/^[1-9]\d* still to read$/,
		);
		expect(draw(reading, "now", true).has("left")).toBe(false);
	});

	test("a press the server runs names its element and nothing else", () => {
		const { elements } = toRender(reading, "more");
		expect(elements.start?.on).toEqual({
			press: { action: "task", params: { el: "start" } },
		});
		expect(elements.fetch?.on).toEqual({
			press: { action: "refresh", params: { el: "fetch" } },
		});
		expect(elements.clear?.on).toEqual({
			press: {
				action: "setState",
				params: { statePath: "/ui/long", value: false },
			},
		});
	});
});

test("the stored definitions hold every part and every press", () => {
	const els = Object.values(defs).flatMap(({ def }) =>
		def.pages.flatMap((page) => Object.values(page.els)),
	);
	expect(new Set(els.map((el) => el.type))).toEqual(
		new Set(Object.keys(PARTS) as PartType[]),
	);
	expect(new Set(els.flatMap((el) => el.on?.press?.do ?? []))).toEqual(
		new Set(Object.keys(PRESSES) as Press["do"][]),
	);
});

describe("a bad definition is refused with a code and a place", () => {
	const all = { ...refused, ...wrong };
	const refuse = (name: string, { code, path, change, host }: Bad) =>
		test(`${code}: ${name}`, () => {
			expect(faultsOf(changed(change), { ...readingHost, ...host })).toEqual([
				[code, path],
			]);
		});
	for (const [name, bad] of Object.entries(all)) refuse(name, bad);

	test("each with a code of its own", () => {
		const codes = Object.values({ ...all, ...forgetful }).map(
			({ code }) => code,
		);
		expect(codes.length).toBeGreaterThan(30);
		expect(new Set(codes).size).toBe(codes.length);
	});

	test("what could not be read is one fault, not one more wherever it is named", () => {
		const def: Loose = structuredClone(reading);
		def.pages[0].els.word.type = "Textfield";
		def.queries.Turned = def.queries.turned;
		delete def.queries.turned;
		def.pages[0].els.nums.props.lead = "Turned";
		def.pages[0].els.way.props.value = 1;
		def.pages[0].els.Line = def.pages[0].els.line;
		delete def.pages[0].els.line;
		def.pages[0].els.top.children[2] = "Line";
		expect(faultsOf(def)).toEqual([
			["bad_id", "/queries/Turned"],
			["bad_id", "/pages/0/els/Line"],
			["unknown_part", "/pages/0/els/word/type"],
		]);
		const kindless: Loose = structuredClone(reading);
		kindless.kinds[0].id = "Book";
		expect(faultsOf(kindless)).toEqual([["bad_id", "/kinds/0/id"]]);
	});

	test("a column is a name of a field in use, not something that reads like one", () => {
		for (const column of [["title"], "shelf", "author", 1]) {
			const def: Loose = structuredClone(reading);
			def.pages[0].els.table.props.columns = ["when", column];
			expect(faultsOf(def)).toEqual([
				["unknown_field", "/pages/0/els/table/props/columns/1"],
			]);
		}
	});

	test("every fault is told at once", () => {
		const def: Loose = structuredClone(reading);
		def.kinds[0].name = "";
		def.queries.newest.pick = "first";
		def.pages[1].els.go.on.press.page = "later";
		expect(faultsOf(def)).toEqual([
			["empty", "/kinds/0/name"],
			["wrong_type", "/queries/newest/pick"],
			["unknown_page", "/pages/1/els/go/on/press/page"],
		]);
	});
});

describe("old records under a new definition", () => {
	for (const [name, { code, path, change, past }] of Object.entries(forgetful))
		test(`${code}: ${name}`, () => {
			const next = changed(change);
			expect(faultsOf(next)).toEqual([]);
			const older = past && (changed(past) as SpaceDef);
			expect(
				faultsOf(
					next,
					{ ...readingHost, ...(older && { past: [older] }) },
					reading,
				),
			).toEqual([[code, path]]);
		});

	test("a definition may be renamed, retired, widened and added to", () => {
		const next = changed((def) => {
			const [book, loan] = def.kinds;
			book.name = "Volume";
			book.fields[0].name = "Its title";
			book.fields[1].retired = true;
			book.fields[2].min = 0;
			delete book.fields[2].max;
			book.fields[3].step = 1;
			book.fields[4].choices.push("beyond words");
			book.fields.push({
				id: "isbn",
				name: "ISBN",
				type: "text",
				optional: true,
			});
			delete loan.retired;
			def.kinds.push({
				id: "film",
				name: "Film",
				show: "{title}",
				fields: [{ id: "title", name: "Title", type: "text" }],
			});
			// The retired field was on a list and in a count.
			def.queries.unread = { from: "book", pick: "count" };
			def.pages[0].els.list = { type: "Divider", props: {} };
			delete def.pages[0].els.table.props.where;
		});
		expect(faultsOf(next, readingHost, reading)).toEqual([]);
	});

	test("a number that comes back after an older version keeps its unit", () => {
		const weight = (unit?: string) =>
			changed((def) => {
				def.kinds[0].fields.push({
					id: "weight",
					name: "Weight",
					type: "number",
					optional: true,
					...(unit && { unit }),
				});
			});
		const host = { ...readingHost, past: [weight("kg") as SpaceDef] };
		expect(faultsOf(weight("lb"), host, reading)).toEqual([
			["id_reused", "/kinds/0/fields/6"],
		]);
		expect(faultsOf(weight(), host, reading)).toEqual([
			["id_reused", "/kinds/0/fields/6"],
		]);
		expect(faultsOf(weight("kg"), host, reading)).toEqual([]);
	});

	test("what every older version let in counts, also after going back to an older one", () => {
		const pages = (more: object) =>
			changed((def) => {
				Object.assign(def.kinds[0].fields[2], more);
			}) as SpaceDef;
		const host = (more: object) => ({ ...readingHost, past: [pages(more)] });
		const at = "/kinds/0/fields/2";
		// Without a unit, then in sheets, then back to no unit.
		const sheets = host({ unit: "sheets" });
		expect(faultsOf(pages({ unit: "leaves" }), sheets, reading)).toEqual([
			["field_unit", at],
		]);
		expect(faultsOf(pages({ unit: "sheets" }), sheets, reading)).toEqual([]);
		// The wider limit is gone again, and its records are still there.
		const wide = host({ max: 9000 });
		expect(faultsOf(pages({ max: 5000 }), wide, reading)).toEqual([
			["field_narrowed", at],
		]);
		expect(faultsOf(pages({ max: 9000 }), wide, reading)).toEqual([]);
		// One fault is told once, however many versions it is one for.
		expect(
			faultsOf(
				pages({ max: 2000 }),
				{ ...readingHost, past: [reading, pages({ max: 9000 }), reading] },
				reading,
			),
		).toEqual([["field_narrowed", at]]);
	});

	test("a lower limit may not move the steps off the values already taken", () => {
		const minutes = (more: object) =>
			changed((def) => {
				Object.assign(def.kinds[0].fields[3], more);
			});
		for (const min of [-1, -2.5, -12])
			expect(faultsOf(minutes({ min }), readingHost, reading)).toEqual([
				["field_narrowed", "/kinds/0/fields/3"],
			]);
		expect(faultsOf(minutes({ min: -10 }), readingHost, reading)).toEqual([]);
		expect(
			faultsOf(minutes({ min: -1, step: 1 }), readingHost, reading),
		).toEqual([]);
		// Without a `min` the steps are counted from nothing.
		const before = minutes({ min: 2 }) as SpaceDef;
		expect(faultsOf(minutes({ min: undefined }), readingHost, before)).toEqual([
			["field_narrowed", "/kinds/0/fields/3"],
		]);
	});

	test("retired fields do not use up the room for new ones", () => {
		const next = changed((def) => {
			for (let index = 0; index < 20; index++)
				def.kinds[0].fields.push({
					id: `old_${index}`,
					name: "Old",
					type: "text",
					optional: true,
					retired: true,
				});
		});
		expect(faultsOf(next)).toEqual([]);
	});
});

describe("a custom part on a host without a runner", () => {
	const host = { ...readingHost, runner: false };

	test("stays when it is already live as it stands, whatever else changes", () => {
		// A database gives the keys back in another order.
		const { props } = reading.pages[1]?.els.wheel ?? {};
		const next = changed((def) => {
			def.pages[1].name = "Even more";
			def.pages[1].els.wheel.props = Object.fromEntries(
				Object.entries(props ?? {}).reverse(),
			);
		});
		expect(faultsOf(next, host, reading)).toEqual([]);
	});

	test("cannot be changed", () => {
		const next = changed((def) => {
			def.pages[1].els.wheel.props.height = 400;
		});
		expect(faultsOf(next, host, reading)).toEqual([
			["custom_off", "/pages/1/els/wheel"],
		]);
	});

	test("stands where it is seen as soon as the page opens, when it is new", () => {
		const tried = { ...host, runner: true };
		const wrapped = (type: string, props: object, more: object = {}) =>
			changed((def) => {
				const page = def.pages[1];
				page.els.wheel = {
					...page.els.wheel,
					props: { ...page.els.wheel.props, height: 400 },
					...more,
				};
				if (!type) return;
				page.els.around = { type, props, children: ["wheel"] };
				for (const at of ["main", "side"])
					page[at] = page[at].map((id: string) =>
						id === "wheel" ? "around" : id,
					);
			});
		const misplaced = [["not_placed", "/pages/1/els/wheel"]];
		expect(faultsOf(wrapped("", {}), tried, reading)).toEqual([]);
		expect(
			faultsOf(wrapped("Section", { title: "A" }), tried, reading),
		).toEqual([]);
		expect(
			faultsOf(wrapped("Fold", { title: "A", open: true }), tried, reading),
		).toEqual([]);
		expect(faultsOf(wrapped("Fold", { title: "A" }), tried, reading)).toEqual(
			misplaced,
		);
		expect(
			faultsOf(wrapped("Dialog", { label: "A", title: "A" }), tried, reading),
		).toEqual(misplaced);
		expect(
			faultsOf(
				wrapped("", {}, { visible: { $state: "/me/owner", eq: true } }),
				tried,
				reading,
			),
		).toEqual(misplaced);
	});

	test("the example needs none", () => {
		expect(faultsOf(health, healthHost)).toEqual([]);
	});
});

describe("hostile input", () => {
	const codes = (input: unknown) => faultsOf(input).map(([code]) => code);

	test("keys that every object answers to are neither taken nor found", () => {
		const text = JSON.stringify(reading).replace(
			'"nums":{',
			'"__proto__":{"type":"Divider","props":{}},"nums":{',
		);
		expect(codes(JSON.parse(text))).toEqual(["unknown_key"]);
		expect(({} as Loose).type).toBeUndefined();
		const def: Loose = structuredClone(reading);
		def.pages[0].els.nums.props.lead = "constructor";
		def.pages[0].els.echo.props.text = { $state: "/ui/constructor" };
		def.pages[0].els.top.children.push("constructor");
		def.pages[0].els.line.type = "constructor";
		def.pages[1].els.ask.on.press.do = "constructor";
		expect(codes(def).toSorted()).toEqual([
			"bad_path",
			"unknown_element",
			"unknown_part",
			"unknown_press",
			"unknown_query",
		]);
	});

	test("values that are no JSON", () => {
		const circle: Loose = structuredClone(reading);
		circle.pages[0].els.line.props = circle;
		expect(codes(circle)).toEqual(["nested_too_deep"]);
		// Twelve levels of ten references each: small in memory, endless as text.
		let laugh: Loose = "ha";
		for (let level = 0; level < 12; level++) laugh = Array(10).fill(laugh);
		expect(codes({ v: 1, kinds: laugh })).toEqual(["too_large"]);
		expect(codes({ v: 1, kinds: Array(1e9) })).toEqual(["too_large"]);
		const trap = {
			get v() {
				throw new Error("no");
			},
		};
		const { proxy, revoke } = Proxy.revocable({}, {});
		revoke();
		expect(codes(trap)).toEqual(["not_a_definition"]);
		expect(codes(proxy)).toEqual(["not_a_definition"]);
		for (const input of [undefined, null, 1, "{}", [], () => {}, Symbol("x")])
			expect(codes(input)).toEqual(["not_a_definition"]);
		expect(codes({ v: 1n })).toEqual(["wrong_type"]);
	});

	test("ten thousand faults are cut short", () => {
		const def: Loose = structuredClone(reading);
		for (let index = 0; index < 10_000; index++) def[`k${index}`] = 1;
		expect(codes(def)).toHaveLength(LIMITS.faults);
	});

	test("a page of elements that all point at each other", () => {
		const ids = Array.from({ length: LIMITS.elements }, (_, n) => `e${n}`);
		const def: Loose = {
			v: 1,
			kinds: [],
			queries: {},
			pages: [
				{
					id: "p",
					name: "P",
					main: ids,
					side: ids,
					els: Object.fromEntries(
						ids.map((id) => [id, { type: "Stack", props: {}, children: ids }]),
					),
				},
			],
		};
		// The first hundred faults, all of them about the first way down.
		expect(new Set(codes(def))).toEqual(new Set(["cycle", "too_deep"]));
	});

	/** Any place in a definition, replaced, removed or copied elsewhere. */
	test("two thousand definitions broken at random are refused or can be drawn", () => {
		let seed = 1224;
		const random = (below: number) => {
			seed = (seed * 16807) % 2147483647;
			return seed % below;
		};
		const places = (value: Loose): [Loose, string][] =>
			value !== null && typeof value === "object"
				? Object.keys(value).flatMap((key): [Loose, string][] => [
						[value, key],
						...places(value[key]),
					])
				: [];
		let passed = 0;
		for (let round = 0; round < 2_000; round++) {
			const def: Loose = structuredClone(round % 2 ? reading : health);
			const host = round % 2 ? readingHost : healthHost;
			for (let times = random(2) + 1; times > 0; times--) {
				const all = places(def);
				const [holder, key] = all[random(all.length)] ?? [def, "v"];
				const [other, from] = all[random(all.length)] ?? [def, "v"];
				const junk = [null, -1, "", "x", true, [], {}, 1e300, Number.NaN];
				const what = random(3);
				if (what === 0) delete holder[key];
				else if (what === 1) holder[key] = junk[random(junk.length)];
				else holder[key] = structuredClone(other[from]);
			}
			const checked = check(def, host);
			if (!checked.ok) {
				expect(checked.faults.length).toBeGreaterThan(0);
				expect(checked.faults.map((fault) => fault.code)).not.toContain(
					"render",
				);
				continue;
			}
			passed++;
			expect(check(checked.def, host)).toEqual(checked);
		}
		expect(passed).toBeGreaterThan(20);
	}, 60_000);
});
