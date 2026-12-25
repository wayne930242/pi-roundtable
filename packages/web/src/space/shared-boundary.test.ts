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
import { addVersion, seedRecords, seedSpace } from "../testing/space-seed.ts";
import type { RecordSaved, SpaceData, SpaceView } from "./api-types.ts";
import type { SharesView } from "./share-types.ts";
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
	test("a shared entry and its receipt use the form's words but omit its private mark", async () => {
		const id = await create({
			form: { type: "Entry", props: { title: "Add", kinds: ["note"] } },
		});
		const body = entry({ what: "Dinner", much: 6 }, "note");
		for (const _ of [1, 2]) {
			const { record } = await host.ok<RecordSaved>(
				host.request(`/${id}/records`, "POST", body, "member"),
			);
			expect(record.flag).toBeUndefined();
			expect(record.text).toBe("Dinner");
			expect(record.value).toBeNull();
			expect(record.vals).toEqual({ what: "Dinner", much: 6 });
		}
	});
	test("a repeated request only returns fields still offered, never a later edit or the old words", async () => {
		const id = await create({
			form: { type: "Entry", props: { title: "Add", kinds: ["note"] } },
		});
		const body = entry({ what: "PRIVATE", much: 6 }, "note");
		const save = async () =>
			(
				await host.ok<RecordSaved>(
					host.request(`/${id}/records`, "POST", body, "member"),
				)
			).record;
		const { id: record } = await save();
		await host.sql`UPDATE web_space_records SET vals='{"much":10}'::jsonb WHERE id=${record}`;
		const { def } = await host.view(id);
		const note = def.kinds[0];
		if (!note?.fields[0]) throw new Error("missing note");
		note.fields[0].retired = true;
		note.show = "{much} cups";
		await addVersion(host.sql, id, def);
		const repeated = await save();
		expect(repeated.vals).toEqual({ much: 6 });
		expect(repeated.text).toBe("6 cups");
		for (const preview of [true, false]) {
			const shown = (await read<SpaceView>(id, "", preview)).def;
			expect(shown.kinds[0]?.show).toBe("{much} cups");
			expect(JSON.stringify(shown)).not.toContain("what");
		}
	});
	test("a receipt for a form no longer offered carries neither values nor words", async () => {
		// The kind itself remains visible through a table, but not as a form.
		const id = await create(
			{
				form: { type: "Entry", props: { title: "Add", kinds: ["note"] } },
				table: {
					type: "Table",
					props: { queries: ["all"], columns: ["text"] },
				},
			},
			{ all: { from: "note", pick: "rows" } },
		);
		const body = entry({ what: "PRIVATE" }, "note");
		const save = () =>
			host.ok<RecordSaved>(
				host.request(`/${id}/records`, "POST", body, "member"),
			);
		await save();
		const { def } = await host.view(id);
		const form = def.pages[0]?.els.form;
		if (!form) throw new Error("missing form");
		Object.assign(form, mine);
		await addVersion(host.sql, id, def);
		expect((await save()).record).toMatchObject({ vals: {}, text: "" });
	});
	for (const resting of ["disabled", "login"] as const)
		test(`the ${resting} grant can still be stopped but is not a reader`, async () => {
			const id = await create({
				txt: { type: "Text", props: { text: "hello" } },
			});
			const guest = await personOf(host, "guest");
			await shelf.share(id, "guest");
			if (resting === "disabled")
				await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${guest}`;
			else
				await host.sql`UPDATE principal_identities SET provider='away' WHERE principal_id=${guest} AND provider='space'`;
			try {
				const path = `/${id}/shares`;
				const grant = async () =>
					(await host.ok<SharesView>(host.request(path))).people.find(
						(p) => p.id === guest,
					);
				expect(await grant()).toEqual({ name: "guest", id: guest, resting });
				expect((await host.view(id)).people).toEqual(["member"]);
				expect(
					(await host.shelf()).spaces.find((s) => s.id === id)?.people,
				).toEqual(["member"]);
				expect(await shelf.share(id, "member")).toMatchObject({
					people: ["member"],
				});
				const act = shelf.once();
				await shelf.archive(id, act);
				expect((await shelf.restore(id, act.requestId)).people).toEqual([
					"member",
				]);
				expect(await grant()).toMatchObject({ resting });
				await host.ok(host.request(`${path}/${guest}`, "DELETE", shelf.once()));
				expect(await grant()).toBeUndefined();
			} finally {
				if (resting === "disabled")
					await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${guest}`;
				else
					await host.sql`UPDATE principal_identities SET provider='space' WHERE principal_id=${guest} AND provider='away'`;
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
