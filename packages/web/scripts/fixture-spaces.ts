import type { testHost } from "pi-roundtable/testing";
import type { SpaceOptions } from "../src/options-types.ts";
import { health, healthHost } from "../src/space/example/health.ts";
import { reading, readingHost } from "../src/space/fixtures/defs/every-part.ts";
import type { SpaceDef, SpaceSource } from "../src/space/types.ts";
import {
	sampleRecords,
	seedCode,
	seedRecords,
	seedSources,
	seedSpace,
} from "../src/testing/space-seed.ts";
import {
	balcony,
	balconyCode,
	balconyName,
	balconyRecords,
} from "./fixture-balcony.ts";
import { trip, tripName } from "./fixture-trip.ts";
import { tripRecords } from "./fixture-trip-records.ts";

// The Spaces of the fixture (FIXTURE_TASKS=1 FIXTURE_SPACES=1): the health example over two months
// of invented records and numbers, one with every part there is and nothing in it, a trip of three
// days with tabs, folds, a dialog and filters in use, and a balcony with a custom part.

const spacesOn = process.env.FIXTURE_SPACES === "1";
const known = { ...healthHost.sources, ...readingHost.sources };

export function fixtureSpaces(): { spaces?: SpaceOptions } {
	if (!spacesOn) return {};
	const sources = Object.entries(known).map(
		([id, info]): SpaceSource => ({ ...info, id, read: async () => ({}) }),
	);
	return { spaces: { sources } };
}

/** The health example with a knight and a schedule that are there, in the place of its invented ones. */
export function healthOf(there: { agent: string; schedule: string }): SpaceDef {
	const named = new Map(Object.entries(there));
	return JSON.parse(
		JSON.stringify(health, (key, value) => named.get(key) ?? value),
	);
}

export async function seedSpaces(
	host: Awaited<ReturnType<typeof testHost>>,
	owner: string,
): Promise<void> {
	if (!spacesOn) return;
	const { AGENTS, SCHEDULES } = await import("pi-roundtable");
	const sql = host.context.database();
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	const [schedule] = await services.get(SCHEDULES).all();
	if (!schedule) throw new Error("the fixture has no schedule");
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
	await seedCode(sql, whose, balconyCode);
	const pots = await seedSpace(sql, {
		...whose,
		defs: [balcony],
		name: balconyName,
		cloth: "ink",
	});
	await seedRecords(sql, { ...whose, space: pots }, balconyRecords());
	const space = await seedSpace(sql, {
		...whose,
		defs: [
			healthOf({
				agent: directory.agent("nurse") ? "nurse" : "scout",
				schedule: String(schedule.id),
			}),
		],
		name: "Health",
	});
	const count = 60;
	await seedRecords(sql, { ...whose, space }, sampleRecords(health, { count }));
	await seedSources(sql, whose, known, { count });
}
