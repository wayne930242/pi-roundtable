import { expect, test } from "bun:test";
import type { SpaceData } from "../../../src/api-types.ts";
import { checkAnswers } from "../../../src/space/check/samples.ts";
import { health, healthHost } from "../../../src/space/example/health.ts";
import type { QueryRow, SpaceDef } from "../../../src/space/types.ts";
import { loadBuiltInMessages } from "../../lib/messages.ts";
import { CheckServer } from "./server.ts";

const def: SpaceDef = {
	...health,
	queries: {
		bp: { from: "bp", pick: "rows" },
		today: { from: "bp", pick: "count", days: 1 },
		year: { from: "source:watch.sleep", pick: "rows", days: 365, order: "old" },
		limited: { from: "source:watch.sleep", pick: "rows", days: 90, limit: 42 },
		last: { from: "source:watch.sleep", pick: "last" },
	},
};
const space = {
	id: "example",
	name: "Health",
	page: "today",
	cloth: "pine" as const,
	def,
	sources: healthHost.sources ?? {},
	locale: "zh-TW",
};
const sample = checkAnswers(def, { sources: space.sources });
const data = async (date: string) => {
	const server = new CheckServer(space, false, new Date(date));
	return (await server.ask<SpaceData>("spaces/example/data")).answers;
};
const hour = ({ at }: QueryRow) => at.slice(11, 16);

test("the check and the message put the same readings at the same varied UTC times, even before dawn", async () => {
	const times = sample.bp?.rows.map(hour) ?? [];
	expect(new Set(times).size).toBeGreaterThanOrEqual(4);
	for (const date of [
		"2026-05-01T00:01:00Z",
		"2026-05-01T18:24:00Z",
		"2026-05-01T23:59:00Z",
	]) {
		const { bp, today } = await data(date);
		const rows = bp?.rows ?? [];
		expect(rows.map(hour)).toEqual(times);
		expect(today?.value).toBe(1);
		for (const row of rows) {
			expect(row.when.endsWith(hour(row))).toBe(true);
			expect(hour(row) > "00:10" && hour(row) < "23:50").toBe(true);
			expect(Date.parse(row.at)).toBeLessThanOrEqual(Date.parse(date));
		}
	}
});

test("a year has a year of values and respects shorter limits", async () => {
	const { year, limited } = await data("2026-05-01T18:24:00Z");
	const rows = year?.rows ?? [];
	expect(new Set(rows.map((row) => row.at)).size).toBe(365);
	expect(limited?.rows).toHaveLength(42);
	expect(rows.map((row) => row.value)).toEqual(
		sample.year?.rows.map((row) => row.value) ?? [],
	);
});

test("the last duration and rows use the same units as a Chinese axis", async () => {
	await loadBuiltInMessages(space.locale);
	try {
		const { year, last } = await data("2026-05-01T18:24:00Z");
		expect(last?.text).toBe("7 \u5c0f\u6642 24 \u5206");
		expect(year?.rows.at(-1)?.text).toBe(last?.text ?? "");
	} finally {
		await loadBuiltInMessages(undefined);
	}
});
