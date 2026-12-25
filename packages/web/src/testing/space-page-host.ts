import { describeDb } from "pi-roundtable/testing";
import { health, healthHost } from "../space/example/health.ts";
import { OWNER, spaceHost } from "./space-host.ts";
import {
	sampleRecords,
	seedRecords,
	seedSources,
	seedSpace,
} from "./space-seed.ts";

/**
 * A real host with the example Space in it, for the test of the page's own reader and writer
 * (`web/space/host.test.ts`). That test loads this file by name only: the page is checked with the
 * types of a browser, and the server's sources are not.
 */
export interface SpacePageHost {
	/** The id of the Space. */
	id: string;
	owner: string;
	/** Asks what the page asks, by the page's own path: `api/spaces…`; as the owner, or as `member`. */
	answer(path: string, init?: RequestInit, who?: string): Promise<Response>;
	stop(): Promise<void>;
}

export { describeDb };

export async function spacePageHost(): Promise<SpacePageHost> {
	const host = await spaceHost();
	const whose = { team: host.team, owner: OWNER };
	const id = await seedSpace(host.sql, { ...whose, defs: [health] });
	await seedRecords(host.sql, { ...whose, space: id }, sampleRecords(health));
	await seedSources(host.sql, whose, healthHost.sources ?? {});
	// Whoever signed in once can be shared with.
	await host.config("member");
	return {
		id,
		owner: OWNER,
		answer: (path, init, who = "owner") =>
			host.request(
				path.slice("api/spaces".length),
				init?.method,
				init?.body ? JSON.parse(String(init.body)) : undefined,
				who,
				init?.headers as Record<string, string>,
			),
		stop: () => host.stop(),
	};
}
