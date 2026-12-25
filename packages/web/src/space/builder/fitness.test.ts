import { describe, expect, test } from "bun:test";
import type { PlanFault } from "../api-types.ts";
import { health, healthHost } from "../example/health.ts";
import type { SpaceDef } from "../types.ts";
import { faultOf, fitting } from "./fitness.ts";
import type { World } from "./world.ts";

/** Everything the example names. */
const world: World = {
	sources: healthHost.sources ?? {},
	knights: [{ id: "health", name: "Nurse" }],
	schedules: [{ id: "daily-recovery", title: "Every day" }],
};
const without: World = { sources: {}, knights: [], schedules: [] };

/** The example with one part more on its last page. */
function more(el: SpaceDef["pages"][number]["els"][string]): SpaceDef {
	const def = structuredClone(health);
	const page = def.pages.at(-1);
	page?.main.push("more");
	if (page) page.els.more = el;
	return def;
}
const whyOf = (def: SpaceDef, there: World, base?: SpaceDef) => {
	const checked = fitting(def, {
		past: [],
		world: there,
		...(base && { base }),
	});
	return checked.ok ? null : faultOf(checked.faults);
};

describe("what a plan names of the host", () => {
	const asleep = structuredClone(health);
	asleep.queries.sleep_7 = {
		from: "source:watch.sleep",
		days: 3,
		pick: "rows",
	};
	const task = more({
		type: "Button",
		props: { about: "Weight", label: "Look" },
		on: {
			press: {
				do: "task",
				agent: "health",
				title: "Look",
				text: "Look.",
				reads: [],
			},
		},
	});
	const schedule = more({
		type: "Schedule",
		props: { schedule: "daily-recovery" },
	});
	const refresh = more({
		type: "Button",
		props: { about: "The watch", label: "Again" },
		on: { press: { do: "refresh", source: "watch" } },
	});

	test("has to be there where it is new or asked otherwise, and each has its word", () => {
		for (const [def, why, less] of [
			[task, "knight_gone", { knights: [] }],
			[schedule, "schedule_gone", { schedules: [] }],
			[refresh, "source_gone", { sources: {} }],
			[asleep, "source_gone", { sources: {} }],
		] as [SpaceDef, PlanFault, Partial<World>][]) {
			expect(whyOf(def, world, health)).toBeNull();
			expect(whyOf(def, { ...world, ...less }, health)).toBe(why);
			// Without a live version nothing of it was there before.
			expect(whyOf(def, { ...world, ...less })).toBe(why);
		}
	});

	test("may be gone where the part or the query is live and stays as it is", () => {
		expect(whyOf(health, without, health)).toBeNull();
	});
});
