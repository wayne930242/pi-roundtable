import type { testHost } from "pi-roundtable/testing";
import type { SpaceOptions } from "../src/options-types.ts";
import { health, healthHost } from "../src/space/example/health.ts";
import { reading, readingHost } from "../src/space/fixtures/defs/every-part.ts";
import type { SpaceSource } from "../src/space/types.ts";
import {
	sampleRecords,
	seedRecords,
	seedSources,
	seedSpace,
} from "../src/testing/space-seed.ts";
import { trip, tripName } from "./fixture-trip.ts";
import { tripRecords } from "./fixture-trip-records.ts";

// The Spaces of the fixture (FIXTURE_TASKS=1 FIXTURE_SPACES=1): the health example over two months
// of invented records and numbers, one with every part there is and nothing in it, and a trip of
// three days with tabs, folds, a dialog and filters in use.

const spacesOn = process.env.FIXTURE_SPACES === "1";
const known = { ...healthHost.sources, ...readingHost.sources };

export function fixtureSpaces(): { spaces?: SpaceOptions } {
	if (!spacesOn) return {};
	const sources = Object.entries(known).map(
		([id, info]): SpaceSource => ({ ...info, id, read: async () => ({}) }),
	);
	return { spaces: { sources } };
}

export async function seedSpaces(
	host: Awaited<ReturnType<typeof testHost>>,
	owner: string,
): Promise<void> {
	if (!spacesOn) return;
	const { AGENTS } = await import("pi-roundtable");
	const sql = host.context.database();
	const { team } = host.context.services.get(AGENTS);
	const whose = { team: team.teamId ?? team.guildId, owner };
	await seedSpace(sql, {
		...whose,
		defs: [reading],
		name: "Reading",
		cloth: "wine",
	});
	const away = await seedSpace(sql, {
		...whose,
		defs: [trip],
		name: tripName,
		cloth: "bark",
	});
	await seedRecords(sql, { ...whose, space: away }, tripRecords());
	const space = await seedSpace(sql, {
		...whose,
		defs: [health],
		name: "Health",
	});
	const count = 60;
	await seedRecords(sql, { ...whose, space }, sampleRecords(health, { count }));
	await seedSources(sql, whose, known, { count });
}
