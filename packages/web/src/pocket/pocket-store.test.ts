import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { PocketNote } from "../api-types.ts";
import { APP_MIGRATIONS } from "../app/migrations.ts";
import { pocketHost } from "../testing/pocket-host.ts";

describeDb("pocket storage through the owner API", () => {
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	afterAll(async () => app?.stop());

	test("a retried create and migration leave a saved paper and its Markdown intact", async () => {
		const id = crypto.randomUUID();
		const body = "  - [ ] café\r\n\n```steps\n- keep: 💡\n``` \n\t";
		const note = await app.put(id, {
			body,
			title: "  idea  ",
			color: "rose",
			pinned: true,
		});
		expect(note).toMatchObject({
			id,
			version: 1,
			title: "  idea  ",
			body,
			color: "rose",
			pinned: true,
			archivedAt: null,
			tasks: [],
		});
		const migration = APP_MIGRATIONS.find((m) => m.name === "web-pocket-notes");
		expect(migration).toBeDefined();
		await migration?.up(app.sql);
		expect(await app.put(id, { body: "overwrite" })).toEqual(note);
		expect((await app.page("?q=caf")).notes).toEqual([note]);
	});

	test("concurrent edits have one winner; a stale editor gets that exact version", async () => {
		const id = crypto.randomUUID();
		await app.put(id, { title: "race" });
		const writes = await Promise.all(
			["A", "B"].map((body) =>
				app.request(`/${id}`, "PATCH", { version: 1, body }),
			),
		);
		expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
		const winner = (await writes.find((r) => r.ok)?.json()) as PocketNote;
		expect(winner).toMatchObject({
			id,
			version: 2,
			title: "race",
			color: "vellum",
			pinned: false,
		});
		expect(await writes.find((r) => !r.ok)?.json()).toEqual({
			current: winner,
		});
		expect(await app.put(id)).toEqual(winner);
	});

	test("literal, case-insensitive title and body search with stable pin and time pagination", async () => {
		const ids = [
			crypto.randomUUID(),
			crypto.randomUUID(),
			crypto.randomUUID(),
		] as const;
		for (const [index, id] of ids.entries())
			await app.put(id, {
				title: index === 0 ? "Match%_" : "",
				body: index > 0 ? "match%_" : "",
				pinned: index === 0,
			});
		await app.put(crypto.randomUUID(), { body: "MATCHabc" });
		await app.put(crypto.randomUUID(), { body: "MATCH%X" });
		const query = "?archived=0&q=MATCH%25_&limit=2";
		const first = await app.page(query);
		expect(first.notes.map((n) => n.id)).toEqual([ids[0], ids[2]]);
		expect(first.next).toBeTruthy();
		const last = await app.page(
			`${query}&cursor=${encodeURIComponent(first.next ?? "")}`,
		);
		expect(last.notes.map((n) => n.id)).toEqual([ids[1]]);
		expect(last.next).toBeNull();
	});

	test("archive and restore are idempotent; an earlier version cannot overwrite either", async () => {
		const id = crypto.randomUUID();
		await app.put(id, { title: "shelved" });
		const archived = await app.post(`${id}/archive`);
		expect(archived.archivedAt).toBeTruthy();
		expect(await app.post(`${id}/archive`)).toEqual(archived);
		expect((await app.page("?q=shelved")).notes).toEqual([]);
		expect((await app.page("?archived=1")).notes).toEqual([archived]);
		const restored = await app.post(`${id}/restore`);
		expect(restored).toMatchObject({ version: 3, archivedAt: null });
		expect(await app.post(`${id}/restore`)).toEqual(restored);
		expect(
			(await app.request(`/${id}`, "PATCH", { version: 1, pinned: true }))
				.status,
		).toBe(409);
	});

	test("a page reads the notes it names, or those of a task, wherever they are filed", async () => {
		const [open, filed, other] = [
			crypto.randomUUID(),
			crypto.randomUUID(),
			crypto.randomUUID(),
		] as const;
		for (const id of [open, filed, other]) await app.put(id, { body: "named" });
		await app.put(other, { body: "someone else's" }, "other");
		const { task } = await app.task(filed, {
			requestId: crypto.randomUUID(),
			title: "From the filed one",
			assignee: null,
		});
		await app.post(`${filed}/archive`);
		const ids = async (query: string, who?: string) =>
			(await app.page(query, who)).notes.map((note) => note.id).sort();
		expect(await ids(`?ids=${open},${filed}`)).toEqual([open, filed].sort());
		expect(await ids(`?ids=${open},${filed}`, "other")).toEqual([]);
		expect(await ids(`?task=${task.id}`)).toEqual([filed]);
		expect(await ids(`?task=${task.id}`, "other")).toEqual([]);
		for (const query of [
			"?ids=",
			"?ids=not-one",
			"?task=not-one",
			`?ids=${Array.from({ length: 101 }, () => open)}`,
		])
			expect((await app.request(query)).status).toBe(400);
	});
});
