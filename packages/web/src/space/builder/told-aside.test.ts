import { expect, test } from "bun:test";
import { isRenumbering, Plans } from "../../testing/told-plans.ts";
import { health } from "../example/health.ts";
import { reading } from "../fixtures/defs/every-part.ts";

/** The same as `told-every.test.ts` for a page that changes while another one is drawn. */
for (const [name, live, least] of [
	["health", health, 150],
	["reading", reading, 250],
] as const)
	test(`${name}: no single change on another page goes live untold`, async () => {
		const silent: string[] = [];
		let made = 0;
		for await (const change of new Plans(live).singles(true)) {
			made++;
			if (change.silent !== isRenumbering(change)) silent.push(change.name);
		}
		expect(silent).toEqual([]);
		expect(made).toBeGreaterThan(least);
	}, 60_000);
