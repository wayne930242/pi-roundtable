import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { APP_PROTOCOL } from "../api-types.ts";
import { resolveOptions } from "../options.ts";
import { ORIGIN, ofType } from "../testing/e-host.ts";
import {
	entry,
	OTHER,
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import {
	sampleRecords,
	seedRecords,
	seedSources,
	seedSpace,
} from "../testing/space-seed.ts";
import { refuse } from "../verifier.ts";
import type { RecordSaved, RecordStale } from "./api-types.ts";
import { health, healthHost } from "./example/health.ts";
import type { SpaceDef } from "./types.ts";

const reading = { sys: 121, dia: 78 };
const uuid = () => crypto.randomUUID() as string;

describe("the host option", () => {
	const options = (spaces: unknown) =>
		resolveOptions({
			origin: ORIGIN,
			verifier: () => refuse("no"),
			appearance: { openCoordinator: true },
			spaces,
		} as never);

	test("a source may cap a read at 3 to 366 whole days", () => {
		const withDays = (days: unknown) =>
			options({ sources: [{ ...watch, days }] });
		for (const days of [3, 14, 366])
			expect(withDays(days).spaces?.sources.watch).toMatchObject({ days });
		for (const days of [2, 3.5, 367, Number.NaN, "14", null])
			expect(() => withDays(days)).toThrow("spaces.sources[0].days");
	});

	test("is checked before the host starts", () => {
		expect(options({ sources: [watch] }).spaces?.sources.watch?.name).toBe(
			watch.name,
		);
		expect(options(undefined)).not.toHaveProperty("spaces");
		expect(
			options({ builder: { model: "acme/planner-1" } }).spaces?.builder,
		).toEqual({ model: "acme/planner-1" });
		expect(options({}).spaces).not.toHaveProperty("builder");
		const checker = {
			check: async () => {},
			run: async () => new Uint8Array(),
		};
		expect(options({ checker }).spaces?.check).toMatchObject({
			browser: checker,
			look: "modern",
		});
		expect(options({}).spaces).not.toHaveProperty("check");
		for (const [spaces, said] of [
			[true, "spaces must be an object"],
			[{ sources: watch }, "spaces.sources must be a list"],
			[{ sources: [{ ...watch, id: "My Watch" }] }, "spaces.sources[0].id"],
			[{ sources: [watch, watch] }, "spaces.sources[1].id"],
			[{ sources: [{ ...watch, name: " " }] }, "spaces.sources[0].name"],
			[{ sources: [{ ...watch, series: {} }] }, "spaces.sources[0].series"],
			[
				{ sources: [{ ...watch, series: { a: { name: "A", as: "days" } } }] },
				"spaces.sources[0].series.a",
			],
			[{ sources: [{ ...watch, read: null }] }, "spaces.sources[0].read"],
			[{ builder: "acme/planner-1" }, "spaces.builder must be an object"],
			[{ builder: { model: "planner-1" } }, "spaces.builder.model"],
			[{ checker: true }, "spaces.checker must be a sealed browser"],
			[{ checker: { run() {} } }, "spaces.checker must be a sealed browser"],
		] as const)
			expect(() => options(spaces)).toThrow(said);
	});
});

describeDb("a host without Spaces", () => {
	for (const [name, without] of [
		["the option", { spaces: null }],
		["the task ledger", { ledger: false }],
		["the coordinator's entry", { openCoordinator: false }],
		["the new navigation", { legacyNavigation: true }],
	] as const)
		test(`has no route and no word of them: without ${name}`, async () => {
			const host = await spaceHost(without);
			try {
				expect(await host.config()).not.toHaveProperty("spaces");
				const missing = await host.request();
				expect(missing.status).toBe(404);
				const page = await host.page();
				expect(await page.sees(ofType("spaces"), 50)).toBe(false);
			} finally {
				await host.stop();
			}
		}, 20_000);
});

describeDb("the routes of a Space", () => {
	let host: SpaceHost;
	let space: string;
	const seeded = (defs: SpaceDef[] = [health], more = {}) =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs, ...more });
	const count = async (id: string) => {
		const [row] =
			await host.sql`SELECT count(*)::int AS n FROM web_space_records WHERE space_id = ${id}`;
		return row.n as number;
	};

	beforeAll(async () => {
		host = await spaceHost();
		const whose = { team: host.team, owner: OWNER };
		space = await seeded([health], { name: "Health" });
		await seedRecords(host.sql, { ...whose, space }, sampleRecords(health));
		await seedSources(host.sql, whose, healthHost.sources ?? {});
	}, 30_000);
	afterAll(async () => host?.stop());

	test("the seeded example is on the shelf, opens and answers every query", async () => {
		expect(await host.config()).toMatchObject({ spaces: true });
		expect(await host.config("member")).not.toHaveProperty("spaces");
		const { spaces, archived } = await host.shelf();
		expect(archived).toBe(0);
		const card = spaces.find(({ id }) => id === space);
		expect(card).toMatchObject({
			name: "Health",
			cloth: "pine",
			by: null,
			people: [],
			archivedAt: null,
			cover: { lead: { name: health.queries.sleep_last?.name }, list: null },
		});
		expect(card?.cover?.bars).toHaveLength(7);

		const view = await host.view(space);
		expect(view).toMatchObject({ version: 1, by: null, def: health });
		expect(view).not.toHaveProperty("older");
		expect(view.schedules).toEqual({ "daily-recovery": null });
		expect(view.knights).toEqual({ health: "Nurse" });

		const data = await host.data(space);
		expect(data).toMatchObject({ version: 1, rev: view.rev, failed: [] });
		expect(Object.keys(data.answers).toSorted()).toEqual(
			Object.keys(health.queries).toSorted(),
		);
		expect(data.answers.sleep_7?.rows).toHaveLength(7);
		expect(data.answers.bp_last?.text).toMatch(/^\d+\/\d+$/);
		expect(data.sources.watch).toMatchObject({ name: watch.name });
		expect(data.sources.watch?.at).not.toBeNull();
	});

	test("one query is answered alone, over a day count its chart offers and no other", async () => {
		const some = await host.data(space, "?q=bp_last,all_kg");
		expect(Object.keys(some.answers).toSorted()).toEqual(["all_kg", "bp_last"]);
		const own = await host.data(space, "?q=hrv_n&days=14");
		const more = await host.data(space, "?q=hrv_n&days=30");
		expect(own.answers.hrv_n?.rows).toHaveLength(14);
		expect(more.answers.hrv_n?.rows).toHaveLength(14);
		for (const query of [
			"?q=hrv_n&days=31",
			"?q=sleep_7&days=30",
			"?q=nothing",
			"?q=constructor",
		])
			expect(
				await host.refused(host.request(`/${space}/data${query}`)),
			).toMatchObject({ status: 409, code: "changed" });
		for (const query of [
			"?days=14",
			"?q=hrv_n,sleep_n&days=14",
			"?q=hrv_n&days=x",
			"?q=",
			"?all=1",
		])
			expect(
				await host.refused(host.request(`/${space}/data${query}`)),
			).toMatchObject({ status: 400, code: "bad_request" });
	});

	test("an entry sent twice with one id is one row and one answer", async () => {
		const id = await seeded();
		const body = entry(reading);
		const [first, second] = await Promise.all([
			host.add(id, body),
			host.add(id, body),
		]);
		expect(second).toEqual(first);
		expect(await host.add(id, body)).toEqual(first);
		expect(await count(id)).toBe(1);
		expect(first.record).toMatchObject({
			kind: "bp",
			text: "121/78",
			value: 121,
			vals: reading,
			version: 1,
		});
		expect(first.record).not.toHaveProperty("by");
		expect((await host.data(id, "?q=bp_last")).answers.bp_last?.text).toBe(
			"121/78",
		);

		for (const other of [
			{ ...body, vals: { ...reading, sys: 122 } },
			{ ...body, at: "2026-12-01T08:00:00Z" },
		])
			expect(
				await host.refused(host.request(`/${id}/records`, "POST", other)),
			).toMatchObject({ status: 409, code: "reused" });
		const elsewhere = await seeded();
		expect(
			await host.refused(host.request(`/${elsewhere}/records`, "POST", body)),
		).toMatchObject({ status: 409, code: "reused" });
		expect(await count(id)).toBe(1);
		expect(await count(elsewhere)).toBe(0);
	});

	test("two Spaces asked at once with one id: one of them does it", async () => {
		const spaces = [await seeded(), await seeded()];
		const body = entry(reading);
		const answers = await Promise.all(
			spaces.map((id) => host.request(`/${id}/records`, "POST", body)),
		);
		expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409]);
		const counts = await Promise.all(spaces.map(count));
		expect(counts.toSorted()).toEqual([0, 1]);
	});

	test("a record is changed, removed and put back, each once, and a stale version changes nothing", async () => {
		const id = await seeded();
		const { record } = await host.add(
			id,
			entry({ ...reading, note: "At dawn" }),
		);
		const path = `/${id}/records/${record.id}`;
		const put = async (
			method: string,
			body: object,
			at = path,
		): Promise<RecordSaved> => {
			const response = await host.request(at, method, body);
			expect(response.status).toBe(200);
			return (await response.json()) as RecordSaved;
		};
		const change = {
			requestId: uuid(),
			version: 1,
			vals: { sys: 138, note: null },
		};
		const changed = await put("PATCH", change);
		expect(changed.record).toMatchObject({
			version: 2,
			text: "138/78",
			vals: { sys: 138, dia: 78 },
			flag: true,
			at: record.at,
		});
		expect(changed.record.vals).not.toHaveProperty("note");
		expect(await put("PATCH", change)).toEqual(changed);

		const late = await host.request(path, "PATCH", {
			requestId: uuid(),
			version: 1,
			vals: { sys: 90 },
		});
		expect(late.status).toBe(409);
		expect((await late.json()) as RecordStale).toMatchObject({
			code: "stale",
			current: { version: 2, vals: { sys: 138 } },
		});

		const removal = { requestId: uuid(), version: 2 };
		const removed = await put("DELETE", removal);
		expect(removed.record).toMatchObject({ version: 3, gone: true });
		expect(await put("DELETE", removal)).toEqual(removed);
		const without = await host.data(id, "?q=bp_last,bp_count");
		expect(without.answers.bp_last?.value).toBeNull();
		expect(without.answers.bp_count?.value).toBe(0);
		for (const [method, more] of [
			["PATCH", { vals: { sys: 90 } }],
			["DELETE", {}],
		] as const)
			expect(
				await host.refused(
					host.request(path, method, {
						requestId: uuid(),
						version: 3,
						...more,
					}),
				),
			).toMatchObject({ status: 409, code: "stale", current: { gone: true } });

		const back = await put(
			"POST",
			{ requestId: uuid(), version: 3 },
			`${path}/restore`,
		);
		expect(back.record).toMatchObject({ version: 4, vals: { sys: 138 } });
		expect(back.record).not.toHaveProperty("gone");
		expect(await count(id)).toBe(1);
		expect(back.rev).toBeGreaterThan(removed.rev);
		expect((await host.view(id)).rev).toBe(back.rev);
	});

	test("everyone but its owner gets the same 404 on every route, as for a Space that is not there", async () => {
		const id = await seeded();
		const { record } = await host.add(id, entry(reading));
		const routes = (space: string): [string, string, object?][] => [
			[`/${space}`, "GET"],
			[`/${space}/data`, "GET"],
			[`/${space}/records`, "POST", entry(reading)],
			[
				`/${space}/records/${record.id}`,
				"PATCH",
				{ requestId: uuid(), version: 1, vals: { sys: 90 } },
			],
			[
				`/${space}/records/${record.id}`,
				"DELETE",
				{ requestId: uuid(), version: 1 },
			],
			[
				`/${space}/records/${record.id}/restore`,
				"POST",
				{ requestId: uuid(), version: 1 },
			],
			...["ask_health", "nums", "recovery", "nothing"].map(
				(el): [string, string, object] => [
					`/${space}/press`,
					"POST",
					pressing(el),
				],
			),
			[`/talk?space=${space}`, "GET"],
			["/talk", "POST", { requestId: uuid(), space, text: "x" }],
			[`/${space}/versions`, "GET"],
			[`/${space}/versions/1/use`, "POST", { requestId: uuid(), from: 1 }],
		];
		const said = async (asked: Promise<Response>) => {
			const response = await asked;
			return [response.status, await response.text()];
		};
		const missing = await said(host.request(`/${uuid()}`));
		expect(missing[0]).toBe(404);
		const everywhere = async (space: string, who: string, headers = {}) => {
			for (const [path, method, body] of routes(space))
				expect(
					await said(host.request(path, method, body, who, headers)),
				).toEqual(missing);
		};
		await everywhere(uuid(), "owner");
		await everywhere("not-an-id", "owner");
		await everywhere(id, "other");
		await everywhere(id, "member");
		await everywhere(id, "owner", { "x-task-principal": OTHER });
		expect((await host.shelf("", "other")).spaces).toEqual([]);
		expect(await said(host.request("", "GET", undefined, "member"))).toEqual(
			missing,
		);
		try {
			host.gate(true);
			await everywhere(id, "owner");
			host.gate(false);
			host.state.refused = true;
			await everywhere(id, "owner");
		} finally {
			host.state.refused = false;
			host.gate(false);
		}
		// A record is reached through its own Space alone.
		const mine = await seeded();
		expect(
			await said(
				host.request(`/${mine}/records/${record.id}`, "DELETE", {
					requestId: uuid(),
					version: 1,
				}),
			),
		).toEqual(missing);
		expect((await host.data(id, "?q=bp_count")).answers.bp_count?.value).toBe(
			1,
		);
		// None of their presses did a thing.
		expect(host.turns).toEqual([]);
		expect(
			await host.sql`SELECT 1 FROM web_space_runs WHERE space_id = ${id}`,
		).toHaveLength(0);
		for (const [path, method] of [
			[`/${id}/versions`, "DELETE"],
			[`/${id}/versions/0/use`, "POST"],
			[`/${id}/press`, "GET"],
			[`/${id}/press/more`, "POST"],
			[`/${id}`, "DELETE"],
			[`/${id}/data/more`, "GET"],
		] as const)
			expect((await host.request(path, method)).status).toBe(404);
	});

	test("an older version is shown while the newest one does not open", async () => {
		const broken = { ...health, pages: [{ ...health.pages[0], main: ["no"] }] };
		const id = await seeded([health, broken as SpaceDef]);
		const view = await host.view(id);
		expect(view).toMatchObject({ version: 1, older: true, def: health });
		expect((await host.data(id, "?q=bp_count")).version).toBe(1);
		await host.add(id, entry(reading));
		const none = await seeded([broken as SpaceDef]);
		expect(await host.refused(host.request(`/${none}`))).toMatchObject({
			status: 500,
			code: "unavailable",
		});
		// It does not take the shelf with it.
		const { spaces } = await host.shelf();
		expect(spaces.find((card) => card.id === none)?.cover).toBeNull();
	});

	test("what the database takes too long for is told as failed, and the rest is answered", async () => {
		const id = await seeded();
		let free = () => {};
		const held = new Promise<void>((resolve) => {
			free = resolve;
		});
		let locked = () => {};
		const ready = new Promise<void>((resolve) => {
			locked = resolve;
		});
		// Whoever reads the records waits for as long as this goes on.
		const lock = host.sql.begin(async (tx) => {
			await tx`LOCK TABLE web_space_records IN ACCESS EXCLUSIVE MODE`;
			locked();
			await held;
		});
		await ready;
		const late = setTimeout(free, 12_000);
		try {
			const from = performance.now();
			const one = await host.data(id, "?q=bp_last,sleep_last");
			expect(one.failed).toEqual(["bp_last"]);
			expect(one.answers.sleep_last?.value).toBeGreaterThan(0);
			// A whole page of slow queries gives its connection back all the same.
			const all = await host.data(id);
			expect(performance.now() - from).toBeLessThan(8000);
			expect(all.failed).toContain("bp_last");
		} finally {
			clearTimeout(late);
			free();
			await lock;
		}
		expect((await host.data(id)).failed).toEqual([]);
	}, 20_000);

	test("an archived Space can be read and takes no entry", async () => {
		const id = await seeded();
		const body = entry(reading);
		const first = await host.add(id, body);
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${id}`;
		const shelf = await host.shelf();
		expect(shelf.spaces.map((card) => card.id)).not.toContain(id);
		expect(shelf.archived).toBe(1);
		const put = await host.shelf("?archived=1");
		expect(put.spaces.map((card) => card.id)).toEqual([id]);
		expect((await host.view(id)).archivedAt).not.toBeNull();
		expect(
			await host.refused(
				host.request(`/${id}/records`, "POST", entry(reading)),
			),
		).toMatchObject({ status: 409, code: "archived" });
		expect(await host.add(id, body)).toEqual(first);
		expect((await host.request("?archived=2")).status).toBe(400);
	});

	test("the owner's pages that asked for it hear of a change, once, and nobody else does", async () => {
		const id = await seeded();
		const page = await host.page();
		const others = [
			await host.page("owner", [APP_PROTOCOL]),
			await host.page("other"),
			await host.page("member"),
		];
		const body = entry(reading);
		await host.add(id, body);
		expect(await page.take(ofType("spaces"))).toEqual({
			type: "spaces",
			ids: [id],
		});
		await host.add(id, body);
		expect(await page.sees(ofType("spaces"), 150)).toBe(false);
		for (const other of others)
			expect(await other.sees(ofType("spaces"), 50)).toBe(false);
	});
});
