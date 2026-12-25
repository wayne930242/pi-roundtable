import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	entry,
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import type { RecordSaved } from "./api-types.ts";
import { health } from "./example/health.ts";
import { LIMITS } from "./limits.ts";
import type { SpaceDef } from "./types.ts";

const reading = { sys: 121, dia: 78 };
const uuid = () => crypto.randomUUID() as string;

describeDb("what a Space takes", () => {
	let host: SpaceHost;
	beforeAll(async () => {
		host = await spaceHost();
	}, 30_000);
	afterAll(async () => host?.stop());

	const seeded = (...defs: SpaceDef[]) =>
		seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: defs.length ? defs : [health],
		});
	const refused = (id: string, body: object) =>
		host.refused(host.request(`/${id}/records`, "POST", body));

	test("values within the limits of their fields, each told apart", async () => {
		const id = await seeded();
		await host.add(id, entry({ sys: 50, dia: 180 }));
		await host.add(id, entry({ sys: 260, dia: 30 }));
		expect(await refused(id, entry({ sys: 261, dia: 29 }))).toMatchObject({
			status: 400,
			code: "values",
			fields: { sys: "too_large", dia: "too_small" },
		});
		await host.add(id, entry({ kg: 71.8 }, "kg"));
		expect(await refused(id, entry({ kg: 71.85 }, "kg"))).toMatchObject({
			fields: { kg: "off_step" },
		});
		expect(await refused(id, entry({ sys: 121 }))).toMatchObject({
			fields: { dia: "missing" },
		});
	});

	test("a record of 8 KB and not a byte more", async () => {
		const id = await seeded();
		const room =
			LIMITS.recordBytes - JSON.stringify({ ...reading, note: "" }).length;
		const letters = "\u5b57".repeat(Math.floor(room / 3));
		const note = letters + "a".repeat(room - 3 * letters.length);
		const { record } = await host.add(id, entry({ ...reading, note }));
		expect(record.vals.note).toBe(note);
		expect(
			await refused(id, entry({ ...reading, note: `${note}a` })),
		).toMatchObject({ status: 400, code: "too_long" });
		expect(
			await host.refused(
				host.request(`/${id}/records/${record.id}`, "PATCH", {
					requestId: uuid(),
					version: 1,
					vals: { note: `${note}a` },
				}),
			),
		).toMatchObject({ status: 400, code: "too_long" });
		expect(
			await refused(id, entry({ ...reading, note: "a".repeat(70_000) })),
		).toMatchObject({ status: 400, code: "too_long" });
	});

	test("20,000 records and not one more, those removed counted", async () => {
		const id = await seeded();
		await host.sql`INSERT INTO web_space_records
			(team_id, owner_id, space_id, id, kind, at, vals, by_id, by_name, via, gone_at)
			SELECT ${host.team}, ${OWNER}, ${id}, gen_random_uuid(), 'bp', now() - n * interval '1 hour',
				'{"sys":120,"dia":80}'::jsonb, ${OWNER}, 'Owner', 'page', CASE WHEN n % 2 = 0 THEN now() END
			FROM generate_series(1, ${LIMITS.records - 1}) AS n`;
		const { record } = await host.add(id, entry(reading));
		expect(await refused(id, entry(reading))).toMatchObject({
			status: 409,
			code: "full",
		});
		const path = `/${id}/records/${record.id}`;
		const removed = await host.request(path, "DELETE", {
			requestId: uuid(),
			version: 1,
		});
		expect(removed.status).toBe(200);
		expect(await refused(id, entry(reading))).toMatchObject({ code: "full" });
		const back = await host.request(`${path}/restore`, "POST", {
			requestId: uuid(),
			version: 2,
		});
		expect(back.status).toBe(200);
		const began = performance.now();
		const data = await host.data(id);
		expect(data.failed).toEqual([]);
		expect(data.answers.all_bp?.rows).toHaveLength(LIMITS.rows);
		// Generous: it guards against a query for each record, not against a busy machine.
		expect(performance.now() - began).toBeLessThan(5_000);
	}, 30_000);

	test("no body but the one that was agreed on", async () => {
		const id = await seeded();
		const good = entry(reading);
		for (const body of [
			{ ...good, requestId: undefined },
			{ ...good, requestId: "1" },
			{ ...good, kind: 1 },
			{ ...good, vals: undefined },
			{ ...good, vals: [1] },
			{ ...good, vals: { sys: { $gt: 1 } } },
			{ ...good, by: "Lin" },
			{ ...good, version: 1 },
			{ ...good, at: "yesterday" },
			{ ...good, at: "2026-12-24" },
			{ ...good, at: "1899-12-31T23:59:59Z" },
			{ ...good, at: "2200-01-01T00:00:00Z" },
			{ ...good, at: 0 },
		])
			expect(await refused(id, body)).toMatchObject({
				status: 400,
				code: "bad_request",
			});
		for (const at of ["1900-01-01T00:00:00Z", "2199-12-31T23:59:59.999Z"])
			expect(
				new Date((await host.add(id, entry(reading, "bp", { at }))).record.at),
			).toEqual(new Date(at));
		const { record } = await host.add(id, good);
		const path = `/${id}/records/${record.id}`;
		for (const [method, body] of [
			["PATCH", { requestId: uuid(), version: 1 }],
			["PATCH", { requestId: uuid(), version: 1, vals: {} }],
			["PATCH", { requestId: uuid(), vals: { sys: 90 } }],
			["PATCH", { requestId: uuid(), version: 1, kind: "kg" }],
			["DELETE", { requestId: uuid(), version: 0 }],
			["DELETE", { version: 1 }],
			["DELETE", { requestId: uuid(), version: 1, vals: {} }],
		] as const)
			expect(
				await host.refused(host.request(path, method, body)),
			).toMatchObject({ status: 400, code: "bad_request" });
	});

	test("the time of an entry alone may be changed", async () => {
		const id = await seeded();
		const { record } = await host.add(id, entry(reading));
		const response = await host.request(
			`/${id}/records/${record.id}`,
			"PATCH",
			{ requestId: uuid(), version: 1, at: "2026-01-02T03:04:00Z" },
		);
		expect(await response.json()).toMatchObject({
			record: { at: "2026-01-02T03:04:00.000Z", vals: reading, version: 2 },
		});
	});

	test("no entry of a kind or field that the live version does not take", async () => {
		const retired: SpaceDef = {
			...health,
			kinds: health.kinds.map((kind) =>
				kind.id === "bp"
					? {
							...kind,
							fields: kind.fields.map((field) =>
								field.id === "note" ? { ...field, retired: true } : field,
							),
						}
					: { ...kind, retired: true },
			),
			queries: { bp_last: { from: "bp", pick: "last" } },
			pages: [
				{
					id: "only",
					name: "Only",
					main: ["nums"],
					side: [],
					els: {
						nums: { type: "Numbers", props: { lead: "bp_last", rest: [] } },
					},
				},
			],
		};
		const id = await seeded(health);
		const kg = await host.add(id, entry({ kg: 70 }, "kg"));
		const bp = await host.add(id, entry({ ...reading, note: "kept" }));
		await host.sql`INSERT INTO web_space_versions (team_id, owner_id, space_id, n, name, cloth, def, say)
			VALUES (${host.team}, ${OWNER}, ${id}, 2, 'Health', 'pine', ${JSON.stringify(retired)}::text::jsonb, 'Less')`;
		await host.sql`UPDATE web_spaces SET cur = 2 WHERE id = ${id}`;
		expect((await host.view(id)).version).toBe(2);
		for (const body of [
			entry({ kg: 70 }, "kg"),
			entry(reading, "constructor"),
			entry({ ...reading, note: "x" }),
			entry({ ...reading, pulse: 60 }),
		])
			expect(await refused(id, body)).toMatchObject({
				status: 409,
				code: "changed",
			});
		expect(
			await host.refused(
				host.request(`/${id}/records/${kg.record.id}`, "DELETE", {
					requestId: uuid(),
					version: 1,
				}),
			),
		).toMatchObject({ status: 409, code: "changed" });
		const changed = await host.request(
			`/${id}/records/${bp.record.id}`,
			"PATCH",
			{ requestId: uuid(), version: 1, vals: { sys: 119 } },
		);
		expect(((await changed.json()) as RecordSaved).record.vals).toEqual({
			sys: 119,
			dia: 78,
		});
		// Going back finds everything as it was left.
		await host.sql`UPDATE web_spaces SET cur = 1 WHERE id = ${id}`;
		const { answers } = await host.data(id, "?q=all_bp,all_kg");
		expect(answers.all_bp?.rows[0]?.vals).toEqual({
			sys: 119,
			dia: 78,
			note: "kept",
		});
		expect(answers.all_kg?.rows).toHaveLength(1);
	});
});
