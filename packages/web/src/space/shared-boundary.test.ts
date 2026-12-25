import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import {
	entry,
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedRecords, seedSpace } from "../testing/space-seed.ts";
import type { RecordSaved, SpaceData, SpaceView } from "./api-types.ts";
import type { El, SpaceDef } from "./types.ts";

const mine = { visible: { $state: "/me/owner", eq: true } } as const;
const mood: El = {
	type: "Choice",
	props: { label: "Mood", at: "/ui/mood", choices: ["all", "bad"] },
	...mine,
};
const where = [{ f: "mood", op: "eq", at: "/ui/mood", any: "all" }];
const table: El = {
	type: "Table",
	props: { queries: ["all"], columns: ["when", "text"], where },
};

describeDb("the shared response", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	beforeAll(async () => {
		host = await spaceHost();
		shelf = shelfOf(host);
	}, 30000);
	afterAll(async () => host?.stop());
	async function create(
		els: Record<string, El>,
		queries: SpaceDef["queries"] = {},
	) {
		const def: SpaceDef = {
			v: 1,
			kinds: [
				{
					id: "note",
					name: "Note",
					show: "{what}",
					fields: [
						{ id: "what", name: "What", type: "text" },
						{
							id: "mood",
							name: "Mood",
							type: "choice",
							choices: ["good", "bad"],
							optional: true,
						},
						{ id: "much", name: "Much", type: "number", optional: true },
					],
					flag: { label: "High", any: [{ f: "much", op: "gt", v: 5 }] },
				},
			],
			queries,
			pages: [{ id: "p", name: "P", main: Object.keys(els), side: [], els }],
		};
		const id = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [def],
		});
		await shelf.share(id, "member");
		return id;
	}
	const read = <T>(id: string, path: string, preview = false) =>
		host.ok<T>(
			host.request(
				`/${id}${preview ? "/seen" : ""}${path}`,
				"GET",
				undefined,
				preview ? "owner" : "member",
			),
		);
	test("an owner-only filter discloses neither its field nor its condition; a standing query filter still applies", async () => {
		const id = await create(
			{ mood, table },
			{
				all: {
					from: "note",
					pick: "rows",
					all: [{ f: "mood", op: "eq", v: "bad" }],
				},
			},
		);
		await seedRecords(
			host.sql,
			{ team: host.team, owner: OWNER, space: id },
			["good", "bad"].map((mood) => ({
				kind: "note",
				at: "2026-01-01T00:00:00Z",
				vals: { mood, what: mood === "good" ? "Hidden" : "Dinner" },
			})),
		);
		for (const preview of [false, true]) {
			const { answers } = await read<SpaceData>(id, "/data", preview);
			expect(
				answers.all?.rows.map(({ text, vals }) => ({ text, vals })),
			).toEqual([{ text: "Dinner", vals: {} }]);
			expect(
				JSON.stringify((await read<SpaceView>(id, "", preview)).def),
			).not.toContain("mood");
		}
	});
	test("a shared entry and its receipt omit marks and summaries absent from the form", async () => {
		const id = await create({
			form: { type: "Entry", props: { title: "Add", kinds: ["note"] } },
		});
		const body = entry({ what: "Dinner", much: 6 }, "note");
		for (const _ of [1, 2]) {
			const { record } = await host.ok<RecordSaved>(
				host.request(`/${id}/records`, "POST", body, "member"),
			);
			expect(record.flag).toBeUndefined();
			expect(record.text).toBe("");
			expect(record.value).toBeNull();
			expect(record.vals).toEqual({ what: "Dinner", much: 6 });
		}
	});
	test("a disabled reader is absent from notices, shelf, view and undo without revoking the grant", async () => {
		const id = await create(
			{
				table: {
					type: "Table",
					props: { queries: ["all"], columns: ["text"] },
				},
			},
			{ all: { from: "note", pick: "rows" } },
		);
		const guest = await personOf(host, "guest");
		await shelf.share(id, "guest");
		await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${guest}`;
		try {
			expect(await shelf.share(id, "member")).toMatchObject({
				people: ["member"],
			});
			expect((await host.view(id)).people).toEqual(["member"]);
			expect(
				(await host.shelf()).spaces.find((one) => one.id === id)?.people,
			).toEqual(["member"]);
			const act = shelf.once();
			await shelf.archive(id, act);
			expect((await shelf.restore(id, act.requestId)).people).toEqual([
				"member",
			]);
		} finally {
			await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${guest}`;
		}
		expect((await host.view(id)).people).toContain("guest");
	});
	test("an enabled former owner's grants rest until the role returns", async () => {
		const id = await create({
			txt: { type: "Text", props: { text: "hello" } },
		});
		const roles: { source: string }[] =
			await host.sql`DELETE FROM principal_roles WHERE principal_id=${OWNER} AND role='owner' RETURNING source`;
		try {
			expect(roles).toHaveLength(1);
			expect(await shelf.reads(id, "member")).toBe(404);
			expect((await host.config("member"))?.spaces).toBeUndefined();
		} finally {
			for (const { source } of roles)
				await host.sql`INSERT INTO principal_roles (principal_id,role,source) VALUES (${OWNER},'owner',${source})`;
		}
		expect(await shelf.reads(id, "member")).toBe(200);
	});
	test("a hand pause is not recorded as a pause to undo", async () => {
		const schedule = await shelf.scheduled();
		const id = await shelf.showing(schedule);
		await shelf.store.update("app:agent.health", schedule, { paused: true });
		await shelf.archive(id);
		const [row] = await host.sql`SELECT stopped FROM web_spaces WHERE id=${id}`;
		expect(row.stopped.schedules).toEqual([]);
	});
});
