import { afterAll, beforeAll, expect, test } from "bun:test";
import { agentRoomKey } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { START_OVER_TEXT, type WorkSourcesView } from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootLogin } from "../testing/work-handoff-host.ts";
import { WEB_APP } from "../web-app.ts";

describeDb("a login that ends while a deletion waits", () => {
	let app: Awaited<ReturnType<typeof bootLogin>>;
	const sql = () => app.host.context.database();
	beforeAll(async () => {
		app = await bootLogin(false, true);
	}, 30_000);
	afterAll(async () => app?.stop());

	async function login() {
		// Another host's sessions: ending one there tells this host nothing.
		const sessions = new WebSessions(sql(), { days: 1 });
		const { token } = await sessions.create(app.actor("owner"), app.owner);
		const http = (path: string, method = "GET", body?: unknown) =>
			rest(app, path, {
				method,
				headers: {
					"x-task-principal": encodeURIComponent(app.owner),
					cookie: `__Secure-rt_session=${token}`,
				},
				...(body !== undefined && { body: JSON.stringify(body) }),
			});
		return { http, end: () => sessions.end(token) };
	}

	async function task() {
		const made = await app.book.create({ title: "finished" });
		const { id, version } = await app.book.change(made, { kind: "archive" });
		return {
			path: `tasks/${id}`,
			body: { version },
			left: () => sql()`SELECT 1 FROM ledger_tasks WHERE id=${id}`,
			hold: (tx: ReturnType<typeof sql>) =>
				tx`SELECT 1 FROM ledger_tasks WHERE id=${id} FOR UPDATE`,
		};
	}
	async function segment() {
		const room = agentRoomKey(app.surface, "guide");
		const add = (kind: "owner" | "system", text: string) =>
			app.log.append({ room, kind, author: "Owner", text });
		const { id } = await add("owner", "ended");
		await add("system", START_OVER_TEXT);
		const { http } = await login();
		const listed = await http("tasks/sources");
		const { entries } = (await listed.json()) as WorkSourcesView;
		const entry = entries.find((one) => one.segment === id);
		if (!entry) throw new Error("the conversation is not listed");
		return {
			path: `tasks/sources/${encodeURIComponent(room)}?generation=${entry.generation}&segment=${id}`,
			body: undefined,
			left: () => sql()`SELECT 1 FROM web_room_messages WHERE id=${id}`,
			hold: (tx: ReturnType<typeof sql>) =>
				tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["web-segment-purge", room])}, 0))`,
		};
	}

	for (const [kind, make] of Object.entries({ task, segment }))
		for (const loss of ["a logout on another host", "a new required step"])
			test(`${loss} keeps the ${kind}`, async () => {
				const { path, body, left, hold } = await make();
				const { http, end } = await login();
				const waiting = await sql().begin(async (tx) => {
					await hold(tx);
					const answer = http(path, "DELETE", body);
					await until(async () => {
						const [row] = await sql()`SELECT 1 FROM pg_stat_activity
							WHERE datname=current_database() AND wait_event_type='Lock'`;
						return row;
					});
					if (loss === "a logout on another host") await end();
					else
						app.host.context.services
							.get(WEB_APP)
							.onboarding.changed(app.owner);
					return { answer };
				});
				expect((await waiting.answer).status).toBe(404);
				expect(await left()).toHaveLength(1);
				expect(app.discarded).toEqual([]);
				const again = await login();
				expect((await again.http(path, "DELETE", body)).status).toBe(200);
				expect(await left()).toHaveLength(0);
				app.discarded.length = 0;
			});
});
