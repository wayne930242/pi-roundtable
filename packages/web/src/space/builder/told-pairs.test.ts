import { expect, test } from "bun:test";
import { sameTold } from "../../testing/builder-told.ts";
import { type Fit, isRenumbering, Plans } from "../../testing/told-plans.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { SpaceDef } from "../types.ts";
import { asLive } from "./changes.ts";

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

/** Whether all that is told of a change alone is told here as well: two parts can have one name. */
function isIn(change: Fit, words: string): boolean {
	const said = change.alone.said;
	return said.length > 0 && said.every((one) => words.includes(one));
}

for (const [name, live, least] of [
	["health", health, 150],
	["reading", reading, 300],
] as const)
	test(`${name}: of two changes neither hides the other`, async () => {
		const plans = new Plans(live);
		const all: Fit[] = [];
		// A table without a title goes by the name of a query, so then it goes by two.
		for await (const change of plans.singles())
			if (!isRenumbering(change) && !/ queries\/\w+\/name$/.test(change.name))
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
					!isIn(out, both.told.words)
				)
					silent.push(`${out.name}, beside ${left.name}`);
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
