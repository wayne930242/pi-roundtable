import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PrivateToolTurn } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { KnightStore } from "../pocket/knight-store.ts";
import { Notebook } from "../pocket/notebook.ts";
import { notebookCalls } from "../pocket/tools.ts";
import { entry, type VaultHost, vaultHost } from "../testing/vault-host.ts";

const turn: PrivateToolTurn = {
	speaker: {
		id: "person",
		principalId: "pocket-owner",
		name: "Owner",
		tier: "owner",
	},
	channel: "app:agent.guide",
	agent: { name: "guide", home: "app:agent.guide", session: "app:agent.guide" },
	signal: undefined,
	attachFile: () => undefined,
	attachment: async () => {
		throw new Error("no files");
	},
	keepPrivate: () => {},
};

function tools(app: VaultHost) {
	const access = {
		scope: { team: app.team, owner: "pocket-owner" },
		check: async () => {},
	};
	const hand = {
		note: crypto.randomUUID(),
		act: () => ({
			id: crypto.randomUUID(),
			agent: "guide",
			caller: null,
			place: turn.channel,
			cause: null,
		}),
	};
	return notebookCalls({
		notebook: new Notebook(
			app.sql,
			{ shut: () => {}, reworded: () => {} },
			{ changed: () => {} },
		),
		turns: {
			open: async () => access,
			write: async (_, _call, run) => run(access, hand),
		},
		logger: app.logger,
		linkOf: (id) => `https://console.example.test/pocket/${id}`,
	});
}

describeDb("no second way into a vault note", () => {
	let app: VaultHost;
	beforeAll(async () => {
		app = await vaultHost();
	});
	afterAll(async () => app?.stop());

	test("search matches the title only; search, read and show expose a fixed shape, never a paragraph", async () => {
		const id = crypto.randomUUID();
		await app.call(`${id}/vault`, "PUT", entry);
		const calls = tools(app);
		for (const query of [entry.content, entry.host, "sendable"]) {
			expect((await app.page(`?q=${query}`)).notes).toEqual([]);
			expect(await calls.search({ query }, turn)).not.toContain(id);
		}
		for (const answer of [
			await calls.search({ query: "Service" }, turn),
			await calls.read({ id, from: 99 }, turn),
			await calls.show({ ids: [id] }, turn),
		]) {
			expect(answer).toContain(id);
			expect(answer).toContain("Service");
			expect(answer).toContain(
				`vault, ${entry.content.length} characters, 1 line, for ${entry.host} (bearer, reading and writing), checks: single-line`,
			);
			expect(answer).toContain("sendable");
			expect(answer).not.toContain(entry.content);
			expect(answer).not.toContain("1| ");
		}
		const acts =
			await app.sql`SELECT kind, before, after FROM web_pocket_acts WHERE note_id=${id}`;
		expect([...acts]).toEqual([{ kind: "show", before: null, after: null }]);
	});

	test("a knight cannot create one, rename, change, archive or restore one, nor leave an undo record", async () => {
		const id = crypto.randomUUID();
		const before = await app.call(`${id}/vault`, "PUT", entry);
		const calls = tools(app);
		const create = { kind: "vault", body: "ordinary words" };
		await expect(calls.create(create, turn)).rejects.toThrow(/vault/i);
		for (const attempt of [
			() => calls.update({ id, title: "rename", version: 1 }, turn),
			() => calls.update({ id, pinned: true }, turn),
			() => calls.update({ id, append: "words" }, turn),
			() => calls.archive({ id }, turn),
			() => calls.archive({ id, archived: false }, turn),
		])
			await expect(attempt()).rejects.toThrow(
				"Only its owner changes a vault note.",
			);
		expect(
			await app.sql`SELECT * FROM web_pocket_acts WHERE note_id=${id}`,
		).toHaveLength(0);
		expect(before).toEqual((await app.page(`?ids=${id}`)).notes[0]);
	});

	test("the old routes refuse body, invite, reading and both suggestion actions, even with a leftover invitation", async () => {
		const id = crypto.randomUUID();
		await app.call(`${id}/vault`, "PUT", entry);
		await app.call(id, "PATCH", { version: 1, body: "" }, 400);
		await app.call(id, "PUT", { body: "words" }, 400);
		await app.call(`${id}/knight`, "PUT", { agent: "scout" }, 400);
		await app.call(`${id}/look`, "POST", { version: 1, open: true }, 400);
		for (const action of ["take", "skip"])
			await app.call(
				`${id}/suggestions/${crypto.randomUUID()}/${action}`,
				"POST",
				{ version: 1 },
				400,
			);
		const scoped = { team: app.team, owner: "pocket-owner" };
		const store = new KnightStore(app.sql, scoped, async () => {});
		await app.sql`INSERT INTO web_pocket_knights (team_id,owner_id,note_id,invite,agent,born) VALUES (${app.team},'pocket-owner',${id},${crypto.randomUUID()},'scout','old')`;
		expect(await store.unread(id)).toBeUndefined();
		const archived = await app.post(`${id}/archive`);
		expect(archived.archivedAt).toBeTruthy();
		expect(await app.post(`${id}/restore`)).toMatchObject({
			body: "",
			archivedAt: null,
			vault: { contentVersion: 1 },
		});
	});

	test("a vault note contributes only a title to a task; from-task always makes a text note", async () => {
		const id = crypto.randomUUID();
		await app.call(`${id}/vault`, "PUT", entry);
		const fields = {
			requestId: crypto.randomUUID(),
			title: entry.title,
			assignee: null,
		};
		const receipt = await app.task(id, fields);
		expect(receipt.note).toMatchObject({ kind: "vault", body: "" });
		expect(await app.book.get(receipt.task.id)).toMatchObject({
			title: entry.title,
			description: "",
		});
		const copy = await app.post("from-task", {
			requestId: crypto.randomUUID(),
			taskId: receipt.task.id,
		});
		expect(copy).toMatchObject({ kind: "text", vault: null, body: "" });
		expect(JSON.stringify([receipt, copy])).not.toContain(entry.content);
	});
});
