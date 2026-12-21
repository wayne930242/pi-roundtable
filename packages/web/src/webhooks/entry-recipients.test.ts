import { expect, spyOn, test } from "bun:test";
import { agentRoomKey, IDENTITY } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { actions, bootHandoff } from "../testing/work-handoff-host.ts";
import { WebhookStore } from "./store.ts";
import type { CreatedWebhookView, WebhookView } from "./types.ts";

const route = "agents/scout/webhooks";
const fixed = () => bootHandoff({ campaigns: true, fixedEntry: "scout" });
type App = Awaited<ReturnType<typeof fixed>>;
async function make(
	app: App,
	createTask = true,
	once = false,
	agent = "scout",
) {
	const response = await rest(app, `agents/${agent}/webhooks`, {
		method: "POST",
		body: JSON.stringify({
			name: "Build",
			expiresInMinutes: 5,
			createTask,
			once,
		}),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as CreatedWebhookView;
}
const post = (
	app: App,
	url: string,
	body: string | Buffer = '{"content":"Report"}',
) =>
	fetch(`http://localhost${new URL(url).pathname}`, {
		unix: app.socket,
		method: "POST",
		body,
	} as never);
const patch = (app: App, id: string, body: unknown, who = "other") =>
	rest(app, `${route}/${id}`, {
		who,
		method: "PATCH",
		body: JSON.stringify(body),
	});
async function lists(app: App, id: string, who = "other") {
	const rows = [];
	for (const list of [route, "webhooks"]) {
		const response = await rest(app, list, { who });
		expect(response.status).toBe(200);
		const { webhooks } = (await response.json()) as { webhooks: WebhookView[] };
		const row = webhooks.find((hook) => hook.id === id);
		if (!row) throw new Error("missing live hook");
		rows.push(row);
	}
	return rows;
}
const reports = (app: App) => {
	const sql = app.host.context.database();
	return sql`SELECT text FROM web_room_messages WHERE room=${agentRoomKey(app.surface, "scout")} AND kind='integration'`;
};

describeDb("shared room webhook settings", () => {
	test("both owner lists identify the current recipient even for identical names; no identifiers or tool disclosure", async () => {
		const app = await fixed();
		try {
			const sql = app.host.context.database();
			const {
				url,
				webhook: { id },
			} = await make(app);
			const [row] =
				await sql`SELECT token_hash FROM web_webhooks WHERE id=${id}`;
			const displayName = "Alex Díaz <name>";
			await sql`UPDATE principals SET display_name=${displayName} WHERE id IN (${app.owner},${app.principal("other")})`;
			for (const who of ["owner", "other"]) {
				for (const hook of await lists(app, id, who)) {
					expect(hook).toMatchObject({
						createTask: true,
						taskRecipient: { displayName, isMe: who === "owner" },
					});
					for (const secret of [
						app.owner,
						app.principal("other"),
						row.token_hash,
						new URL(url).pathname.split("/").pop(),
						"generation",
						"grant",
					])
						expect(JSON.stringify(hook)).not.toContain(secret);
				}
			}
			await sql`UPDATE principals SET display_name=id WHERE id=${app.owner}`;
			for (const hook of await lists(app, id))
				expect(JSON.stringify(hook)).not.toContain(app.owner);
			await sql`UPDATE principals SET display_name=${displayName} WHERE id=${app.owner}`;
			expect((await post(app, url)).status).toBe(204);
			const turn = await until(async () => app.turns[0]);
			const tools = await actions(
				app.host,
				{ ...turn, speaker: app.speaker },
				"tool:webhook_",
			);
			const listed = await tools.get("webhook_list")?.execute("read", {});
			expect(listed?.content[0]?.text).toContain(id);
			for (const secret of [
				displayName,
				"taskRecipient",
				app.owner,
				"createTask",
			])
				expect(JSON.stringify(listed)).not.toContain(secret);
			await sql`DELETE FROM principal_roles WHERE principal_id=${app.principal("other")} AND role='owner'`;
			for (const list of [route, "webhooks"]) {
				const response = await rest(app, list, { who: "other" });
				expect([403, 404]).toContain(response.status);
				expect(await response.text()).not.toContain(displayName);
			}
		} finally {
			await app.stop();
		}
	}, 20000);

	test("a shared hook operation pinned to an earlier login cannot create a report URL or revoke one", async () => {
		const app = await fixed();
		try {
			const { webhook } = await make(app, false);
			const swapped = {
				who: "other",
				headers: { "x-task-principal": encodeURIComponent(app.owner) },
			};
			const create = await rest(app, route, {
				...swapped,
				method: "POST",
				body: JSON.stringify({ name: "Delayed", createTask: false }),
			});
			const remove = await rest(app, `${route}/${webhook.id}`, {
				...swapped,
				method: "DELETE",
			});
			expect([create.status, remove.status]).toEqual([404, 404]);
			const rows = await lists(app, webhook.id);
			expect(rows).toHaveLength(2);
		} finally {
			await app.stop();
		}
	}, 20000);

	test("only an explicit takeover changes books; any owner can turn filing off", async () => {
		const app = await fixed();
		try {
			const {
				url,
				webhook: { id },
			} = await make(app);
			const other = app.ledger.forOwner(
				await app.host.context.services
					.get(IDENTITY)
					.speakerFor(app.principal("other")),
			);
			expect((await patch(app, id, { createTask: true })).status).toBe(409);
			for (const bad of [
				{ createTask: true, name: "Save" },
				{ createTask: true, owner: app.owner },
				{ createTask: false, takeOver: true },
				{ createTask: true, takeOver: "yes" },
			])
				expect((await patch(app, id, bad)).status).toBe(400);
			expect((await post(app, url)).status).toBe(204);
			const first = await app.book.list();
			expect(first).toHaveLength(1);
			expect(
				(await patch(app, id, { createTask: true, takeOver: true })).status,
			).toBe(204);
			for (const who of ["owner", "other"])
				for (const hook of await lists(app, id, who))
					expect(hook).toMatchObject({
						createTask: true,
						taskRecipient: { displayName: "other", isMe: who === "other" },
					});
			expect((await post(app, url)).status).toBe(204);
			expect(
				(await patch(app, id, { createTask: false }, "owner")).status,
			).toBe(204);
			for (const hook of await lists(app, id)) {
				expect(hook.createTask).toBe(false);
				expect(hook).not.toHaveProperty("taskRecipient");
			}
			expect((await post(app, url)).status).toBe(204);
			expect(await app.book.list()).toEqual(first);
			expect(await other.list()).toMatchObject([
				{ assignee: null, sessions: [] },
			]);
			expect(await reports(app)).toHaveLength(3);
		} finally {
			await app.stop();
		}
	}, 20000);

	test("disabled recipient: an accepted post reports, clears the grant and never silently resumes", async () => {
		const app = await fixed();
		try {
			const sql = app.host.context.database();
			const {
				url,
				webhook: { id },
			} = await make(app);
			const checked = await make(app);
			await sql`UPDATE principals SET disabled_at=now() WHERE id=${app.owner}`;
			try {
				expect((await post(app, url)).status).toBe(204);
				for (const hook of [
					...(await lists(app, id)),
					...(await lists(app, checked.webhook.id)),
				]) {
					expect(hook.createTask).toBe(false);
					expect(hook).not.toHaveProperty("taskRecipient");
				}
			} finally {
				await sql`UPDATE principals SET disabled_at=NULL WHERE id=${app.owner}`;
			}
			for (const target of [url, checked.url])
				expect((await post(app, target)).status).toBe(204);
			expect(await reports(app)).toHaveLength(3);
			expect(await app.book.list()).toHaveLength(0);
			expect((await patch(app, id, { createTask: false })).status).toBe(204);
		} finally {
			await app.stop();
		}
	}, 20000);

	for (const change of [
		"owner role regrant",
		"account disable and re-enable",
	]) {
		test(`${change} between receipts invalidates the old opt-in`, async () => {
			const app = await fixed();
			try {
				const sql = app.host.context.database();
				const {
					url,
					webhook: { id },
				} = await make(app);
				if (change === "owner role regrant") {
					await sql`DELETE FROM principal_roles WHERE principal_id=${app.owner} AND role='owner'`;
					await sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${app.owner},'owner','config')`;
				} else {
					await sql`UPDATE principals SET disabled_at=now() WHERE id=${app.owner}`;
					await sql`UPDATE principals SET disabled_at=NULL WHERE id=${app.owner}`;
				}
				expect((await post(app, url)).status).toBe(204);
				expect(await app.book.list()).toHaveLength(0);
				for (const hook of await lists(app, id))
					expect(hook.createTask).toBe(false);
				expect(
					(await patch(app, id, { createTask: true }, "owner")).status,
				).toBe(204);
				expect((await post(app, url)).status).toBe(204);
				expect(await app.book.list()).toHaveLength(1);
			} finally {
				await app.stop();
			}
		}, 20000);
	}

	test("both owner lists return a retryable error if the recipient changes twice during lookup", async () => {
		const app = await fixed();
		try {
			const {
				webhook: { id },
			} = await make(app);
			const entry = app.ledger.entryHooks;
			if (!entry) throw new Error("expected entry hooks");
			const receive = entry.receive;
			const lookups = spyOn(entry, "receive");
			try {
				let changes = 0;
				lookups.mockImplementation(async (target, agent) => {
					const resolve = await receive(target, agent);
					const who = target.owner === app.owner ? "other" : "owner";
					const takeover = await patch(
						app,
						id,
						{ createTask: true, takeOver: true },
						who,
					);
					expect(takeover.status).toBe(204);
					changes++;
					return resolve;
				});
				for (const list of [route, "webhooks"]) {
					changes = 0;
					const response = await rest(app, list);
					expect(changes).toBe(2);
					expect(response.status).toBe(503);
					expect(await response.text()).not.toContain("lookup");
				}
			} finally {
				lookups.mockRestore();
			}
			for (const hook of await lists(app, id, "owner"))
				expect(hook).toMatchObject({
					createTask: true,
					taskRecipient: { isMe: true },
				});
		} finally {
			await app.stop();
		}
	}, 20000);

	test("stale team, definition and malformed recipients can only report; a once URL still expires on acceptance", async () => {
		const app = await fixed();
		try {
			const sql = app.host.context.database();
			for (const wrong of [
				{ team: "foreign" },
				{ agent: "guide" },
				{ generation: "old" },
				{ owner: null },
			]) {
				const {
					url,
					webhook: { id },
				} = await make(app, true, true);
				await sql`UPDATE web_webhooks SET task_target=task_target || ${wrong}::jsonb WHERE id=${id}`;
				expect((await post(app, url)).status).toBe(204);
				expect((await post(app, url)).status).toBe(404);
				expect(
					(await sql`SELECT task_target FROM web_webhooks WHERE id=${id}`)[0]
						.task_target,
				).toBeNull();
			}
			expect(await reports(app)).toHaveLength(4);
			expect(await app.book.list()).toHaveLength(0);
		} finally {
			await app.stop();
		}
	}, 20000);

	test("malformed scalar bindings cannot suppress a valid room report", async () => {
		const app = await fixed();
		try {
			const sql = app.host.context.database();
			const {
				url,
				webhook: { id },
			} = await make(app);
			for (const [value, kind] of [
				['"invalid"', "string"],
				["false", "boolean"],
				["null", "null"],
				["[]", "array"],
			] as const) {
				const [changed] =
					await sql`UPDATE web_webhooks SET task_target=${value}::text::jsonb WHERE id=${id} RETURNING jsonb_typeof(task_target) AS kind`;
				expect(changed.kind).toBe(kind);
				expect((await post(app, url)).status).toBe(204);
				expect(
					(
						await sql`SELECT task_target IS NULL AS cleared FROM web_webhooks WHERE id=${id}`
					)[0].cleared,
				).toBe(true);
				for (const hook of await lists(app, id))
					expect(hook.createTask).toBe(false);
			}
			expect(await reports(app)).toHaveLength(4);
			expect(await app.book.list()).toHaveLength(0);
		} finally {
			await app.stop();
		}
	}, 20000);

	test("ordinary room hooks retain replacement decoding for legacy senders", async () => {
		const app = await fixed();
		try {
			const { url } = await make(app, false, false, "old");
			const bytes = Buffer.concat([
				Buffer.from('{"content":"bad '),
				Buffer.from([255]),
				Buffer.from('"}'),
			]);
			expect((await post(app, url, bytes)).status).toBe(204);
			expect((await until(async () => app.turns[0])).text).toContain("bad �");
		} finally {
			await app.stop();
		}
	}, 20000);

	test("a settings change between credential check and receipt uses the new target under lock", async () => {
		const app = await fixed();
		const verify = WebhookStore.prototype.verify;
		const watch = spyOn(WebhookStore.prototype, "verify");
		try {
			const {
				url,
				webhook: { id },
			} = await make(app, false);
			for (const [createTask, expected] of [
				[true, 1],
				[false, 1],
			] as const) {
				// Force the exact pause a streamed body allows, without sleeping or replacing either HTTP operation.
				watch.mockImplementationOnce(async function (
					this: WebhookStore,
					key,
					token,
				) {
					const original = await verify.call(this, key, token);
					expect((await patch(app, id, { createTask }, "owner")).status).toBe(
						204,
					);
					return original;
				});
				expect((await post(app, url)).status).toBe(204);
				expect(await app.book.list()).toHaveLength(expected);
			}
			expect(await reports(app)).toHaveLength(2);
		} finally {
			watch.mockRestore();
			await app.stop();
		}
	}, 20000);
});
