import { expect, test } from "bun:test";
import { isRenumbering, Plans } from "../../testing/told-plans.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";

/**
 * Whatever changes is told. Beside one honest change stands each other single change that the check
 * lets through, and the person sees another plan than of the honest change alone: other words, or
 * other ink that is not just moved a little. What is pale counts for nothing.
 */
for (const [name, live, least] of [
	["health", health, 350],
	["reading", reading, 380],
] as const)
	test(`${name}: no single change goes live untold`, async () => {
		const silent: string[] = [];
		let made = 0;
		for await (const change of new Plans(live).singles()) {
			made++;
			if (change.silent !== isRenumbering(change)) silent.push(change.name);
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
