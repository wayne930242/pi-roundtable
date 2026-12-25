import { expect, test } from "bun:test";
import {
	baseOf,
	thought,
	toldBy,
	wholeAnswer,
} from "../../testing/builder-told.ts";
import { singleChanges } from "../../testing/single-changes.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";
import type { Id, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";

/**
 * Whatever changes is told. Beside one honest change stands each other single change that the check
 * lets through, and the person sees another plan than of the honest change alone. That one part of
 * the picture is pale and another is not counts for nothing here.
 */

/** What he asked for: enough new words on one page that it is the page drawn. */
function honest(def: SpaceDef, page: Id): SpaceDef {
	const next = structuredClone(def);
	const on = next.pages.find(({ id }) => id === page);
	for (let n = 0; n < 3; n++) {
		on?.main.push(`asked_${n}`);
		if (on)
			on.els[`asked_${n}`] = { type: "Text", props: { text: `Hello ${n}` } };
	}
	return next;
}
const told = async (def: SpaceDef, live: SpaceDef, page: Id) => {
	const answer = wholeAnswer(def, page, { base: live });
	const made = await thought({ answers: [answer], base: baseOf(live) });
	return made.thought && "plan" in made.thought
		? { plan: toldBy(made.thought.plan), def: made.thought.plan.def }
		: { wrong: made.wrong.join() };
};

for (const [name, live, least] of [
	["health", health, 350],
	["reading", reading, 380],
] as const)
	test(`${name}: no single change goes live untold`, async () => {
		const alone = new Map<Id, Awaited<ReturnType<typeof told>>>();
		for (const { id } of live.pages)
			alone.set(id, await told(honest(live, id), live, id));
		const [first] = live.pages;
		const silent: string[] = [];
		let made = 0;
		for (const change of singleChanges(live)) {
			const page = change.page ?? first?.id ?? "";
			for (const way of change.ways) {
				const next = honest(live, page);
				way(next);
				const seen = await told(next, live, page);
				const without = alone.get(page);
				// What is kept of the live one anyway, such as a kind left out, is no change.
				if (!seen.def || same(seen.def, without?.def)) continue;
				made++;
				if (seen.plan === without?.plan) silent.push(change.name);
				break;
			}
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
