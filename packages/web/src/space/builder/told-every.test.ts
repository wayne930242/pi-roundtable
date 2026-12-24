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
		? { plan: toldBy(made.thought.plan) }
		: { wrong: made.wrong.join() };
};

for (const [name, live, least] of [
	["health", health, 700],
	["reading", reading, 700],
] as const)
	test(`${name}: no single change goes live untold`, async () => {
		const alone = new Map<Id, string>();
		for (const { id } of live.pages) {
			const { plan } = await told(honest(live, id), live, id);
			alone.set(id, plan ?? "");
		}
		const [first] = live.pages;
		const silent: string[] = [];
		let made = 0;
		for (const change of singleChanges(live)) {
			const page = change.page ?? first?.id ?? "";
			for (const way of change.ways) {
				const next = honest(live, page);
				way(next);
				const seen = await told(next, live, page);
				if (seen.plan === undefined) continue;
				made++;
				if (seen.plan === alone.get(page)) silent.push(change.name);
				break;
			}
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
