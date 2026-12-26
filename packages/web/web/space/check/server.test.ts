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

test("writes during a check count on the sample day, newest last, even before dawn and across Taipei midnight", async () => {
	const testDef: SpaceDef = {
		...def,
		queries: {
			week: { from: "bp", pick: "rows", daily: "sum", of: "sys", days: 7 },
			newest: { from: "bp", pick: "rows", daily: "last", of: "sys", days: 1 },
			sum: { from: "bp", pick: "sum", of: "sys", days: 1 },
		},
	};
	for (const hour of ["03:00", "07:21", "15:59", "16:01"]) {
		for (const empty of [true, false]) {
			const now = new Date(`2026-12-26T${hour}:00Z`);
			const server = new CheckServer({ ...space, def: testDef }, empty, now);
			const read = async () =>
				(await server.ask<SpaceData>("spaces/example/data")).answers;
			let total = (await read()).sum?.value ?? 0;
			for (const sys of [125, 110]) {
				await server.ask("spaces/example/records", {
					method: "POST",
					body: {
						kind: "bp",
						at: now.toISOString(),
						vals: { sys, dia: 75 },
						requestId: crypto.randomUUID(),
					},
				});
				now.setUTCMinutes(now.getUTCMinutes() + 2);
				total += sys;
				const { week, newest, sum } = await read();
				expect({
					hour,
					daily: week?.value,
					sum: sum?.value,
					last: newest?.value,
				}).toEqual({ hour, daily: total, sum: total, last: sys });
			}
		}
	}
});

for (const hour of ["03:00", "08:00"]) {
	test(`at ${hour} UTC only real today moves to the sample day on add and change`, async () => {
		const now = new Date(`2026-12-26T${hour}:00Z`);
		const today =
			hour === "03:00" ? "2026-12-25T07:20:00.000Z" : now.toISOString();
		const server = new CheckServer(space, true, now);
		const add = async (at: string, sys = 120) =>
			(
				await server.ask<{ record: QueryRow }>("spaces/example/records", {
					method: "POST",
					body: {
						requestId: crypto.randomUUID(),
						kind: "bp",
						at,
						vals: { sys, dia: 75 },
					},
				})
			).record;
		const change = async (row: QueryRow, at: string) =>
			(
				await server.ask<{ record: QueryRow }>(
					`spaces/example/records/${row.id}`,
					{
						method: "PATCH",
						body: { requestId: crypto.randomUUID(), version: row.version, at },
					},
				)
			).record;
		expect((await add(now.toISOString())).at).toBe(today);
		for (const days of [1, 30]) {
			const planned = new Date(now.getTime() + days * 86_400_000).toISOString();
			const tomorrow = await add(planned);
			expect(tomorrow.at).toBe(planned);
			const moved = await change(tomorrow, now.toISOString());
			expect(moved.at).toBe(today);
			expect((await change(moved, planned)).at).toBe(planned);
		}
	});
}

test("moving the newest check entry earlier also changes the day's last reading", async () => {
	const server = new CheckServer(
		{
			...space,
			def: {
				...def,
				queries: {
					last: { from: "bp", pick: "rows", daily: "last", of: "sys", days: 1 },
				},
			},
		},
		true,
		new Date("2026-12-26T08:00:00Z"),
	);
	const read = async () =>
		(await server.ask<SpaceData>("spaces/example/data")).answers.last?.value;
	for (const sys of [120, 130]) {
		const { record } = await server.ask<{ record: QueryRow }>(
			"spaces/example/records",
			{
				method: "POST",
				body: {
					kind: "bp",
					at: `2026-12-26T0${sys === 120 ? 7 : 8}:00:00Z`,
					vals: { sys, dia: 75 },
				},
			},
		);
		expect(await read()).toBe(sys);
		if (sys === 130)
			await server.ask(`spaces/example/records/${record.id}`, {
				method: "PATCH",
				body: { version: 1, at: "2026-12-26T06:00:00Z" },
			});
	}
	expect(await read()).toBe(120);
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
