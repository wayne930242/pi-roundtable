import { expect, test } from "bun:test";
import { sameTold } from "../../testing/builder-told.ts";
import { type Fit, isRenumbering, Plans } from "../../testing/told-plans.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { SpaceDef } from "../types.ts";
import { asLive } from "./changes.ts";
import { same } from "./fitness.ts";

/**
 * One change does not hide another: of two that go live together, both are told. The pairs are those
 * most likely to, of a box and what is in it, and some from far apart. Two changes of one part are
 * none: it is named once, and the sentence says no more than that it is another one.
 */

function* pairsOf(all: readonly Fit[], live: SpaceDef): Generator<[Fit, Fit]> {
	const boxOf = new Map(
		live.pages.flatMap(({ els }) =>
			Object.entries(els).flatMap(([id, { children = [] }]) =>
				// A box goes by the name of what is in it, so with one part in it both have the same.
				children.length < 2
					? []
					: children.map((child): [string, string] => [child, id]),
			),
		),
	);
	for (const [at, one] of all.entries()) {
		const [el] = one.els;
		const box = boxOf.get(el ?? "");
		const around = all.filter(({ els }) => box && els.includes(box));
		for (const step of [0, 7]) {
			const of = around[(at + step) % Math.max(around.length, 1)];
			if (of) yield [of, one];
		}
		const others = all.filter(
			({ page, els }) => page === one.page && els[0] !== el,
		);
		const far = others[(at * 31) % Math.max(others.length, 1)];
		if (far && at % 2 === 0) yield [one, far];
	}
}

/** What a sentence says, and the names it says it of. */
const partsOf = (sentence: string): { says: string; names: string[] } => ({
	says: sentence.replace(/“.*”/s, ""),
	names: sentence.match(/“[^”]*”/g) ?? [],
});
/** Whether all that is told of a change alone is told here as well, be it with more names in one sentence. */
function isIn(change: Fit, said: readonly string[]): boolean {
	const here = said.map(partsOf);
	return (
		change.alone.said.length > 0 &&
		change.alone.said
			.map(partsOf)
			.every(({ says, names }) =>
				here.some(
					(one) =>
						one.says === says &&
						names.every((name) => one.names.includes(name)),
				),
			)
	);
}
/** Whether a part only got the condition that its box has too: then it is there when it was. */
function isOfItsBox(out: Fit, left: Fit, def: SpaceDef): boolean {
	const els = def.pages.find(({ id }) => id === out.page)?.els ?? {};
	const [part = "", box = ""] = [out.els[0], left.els[0]];
	return (
		out.name.startsWith("added visible ") &&
		(els[box]?.children ?? []).includes(part) &&
		same(els[part]?.visible, els[box]?.visible)
	);
}

for (const [name, live, least] of [
	["health", health, 150],
	["reading", reading, 300],
] as const)
	test(`${name}: of two changes neither hides the other`, async () => {
		const plans = new Plans(live);
		const all: Fit[] = [];
		// A table without a title goes by the name of a query, so then it goes by two. A query that has
		// no name goes by the field it is `of`.
		const renames = /( queries\/\w+\/name|^added of queries\/\w+\/of)$/;
		for await (const change of plans.singles())
			if (!isRenumbering(change) && !renames.test(change.name))
				all.push(change);
		const silent: string[] = [];
		let made = 0;
		for (const [one, other] of pairsOf(all, live)) {
			const both = await plans.with(one.page, one, other);
			if (!both) continue;
			made++;
			for (const [left, out] of [
				[one, other],
				[other, one],
			] as const)
				if (
					!asLive(both.def, left.alone.def) &&
					sameTold(both.told, left.alone.told) &&
					!isIn(out, both.said) &&
					!isOfItsBox(out, left, both.def)
				)
					silent.push(`${out.name}, beside ${left.name}`);
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
