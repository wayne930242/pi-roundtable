import { expect, test } from "bun:test";
import { hereOf } from "./builder/here.ts";
import { checkDef } from "./definition.ts";
import { sampleState } from "./sample.ts";
import { sharedView } from "./shared-view.ts";
import type { El, Page, SpaceDef } from "./types.ts";

/** Eight full pages: 1,680 options, a backwards chain that grows one place at a time,
 * and 225 leaves waiting on an unrelated place. */
function crowded(): SpaceDef {
	const pages: Page[] = [];
	const fresh = (): Page => {
		const page: Page = {
			id: `p${pages.length}`,
			name: "P",
			side: [],
			els: {},
			main: [],
		};
		pages.push(page);
		return page;
	};
	let page = fresh();
	const room = () => 80 - Object.keys(page.els).length;
	const put = (id: string, el: El) => {
		if (!room()) page = fresh();
		page.els[id] = el;
		page.main.push(id);
	};
	for (let i = 0; i < 140; i++)
		put(`h${i}`, {
			type: "Choice",
			props: {
				label: "x",
				at: "/ui/z",
				choices: Array.from({ length: 12 }, (_, k) =>
					(i * 12 + k).toString(36),
				),
			},
		});
	for (let i = 259; i >= 0; i--)
		put(`c${i}`, {
			type: "Button",
			props: { about: "m", label: "n" },
			on: { press: { do: "set", at: `/ui/c${i}`, to: true } },
			...(i && { visible: { $state: `/ui/c${i - 1}` as const, eq: true } }),
		});
	let w = 0;
	for (let i = 0; i < 3; i++) {
		page = fresh();
		const ids = [0, 1, 2, 3, 4].map((k) => `s${w}_${k}`);
		const kids = Array.from({ length: 75 }, () => `w${w++}`);
		ids.forEach((id, d) => {
			page.els[id] = {
				type: "Stack",
				props: {},
				children: d < 4 ? [ids[d + 1] as string] : kids,
				visible: { $state: "/ui/z", ne: `!${d}` },
			};
		});
		page.main.push(ids[0] as string);
		for (const id of kids)
			page.els[id] = {
				type: "Divider",
				props: {},
				visible: { $state: "/ui/z", eq: "?" },
			};
	}
	return {
		v: 1,
		kinds: [
			{
				id: "note",
				name: "Note",
				show: "{what}",
				fields: [
					{ id: "what", name: "W", type: "text" },
					{ id: "much", name: "M", type: "number", optional: true, min: -9 },
				],
			},
		],
		queries: { t: { from: "note", pick: "rows", limit: 9 } },
		pages,
	};
}

test("only places that grew wake waiting parts", () => {
	const def = crowded();
	expect(checkDef(def, undefined, { runner: false }).ok).toBe(true);
	expect(def.pages.flatMap((p) => Object.keys(p.els))).toHaveLength(640);
	const start = performance.now();
	const left = sharedView(def);
	const ms = performance.now() - start;
	expect(left.def.pages.flatMap((p) => p.main)).toEqual([]);
	console.info("shared view", JSON.stringify(def).length, "bytes", ms, "ms");
	expect(ms).toBeLessThan(100);
}, 15000);

test("the Builder compares all eight pages against a single reading of each definition", () => {
	const def = crowded();
	let reads = 0;
	const live: SpaceDef = {
		...structuredClone(def),
		get v(): 1 {
			reads++;
			return 1;
		},
	};
	const state = sampleState(def, { sources: {} });
	const name = "Notes";
	const start = performance.now();
	const told = hereOf({
		def,
		name,
		cloth: "pine",
		show: "p4",
		base: { def: live, name, cloth: "pine" },
		state,
		world: { sources: {}, knights: [], schedules: [] },
		say: (s) => s,
	});
	const ms = performance.now() - start;
	console.info(
		"Builder comparison",
		def.pages.length,
		"pages",
		reads,
		"reads",
		ms,
		"ms",
	);
	expect(told).toEqual([]);
	// Reading the version to compare the Space itself is separate from the shared view.
	expect(reads).toBeLessThanOrEqual(2);
	expect(ms).toBeLessThan(1000);
}, 50000);
