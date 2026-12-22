import { afterAll, beforeAll, expect, test } from "bun:test";
import { taskLedger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { APP_PROTOCOL, APPROVAL_PROTOCOL } from "../api-types.ts";
import { resolveOptions } from "../options.ts";
import { Client, ORIGIN, ofType, rest } from "../testing/e-host.ts";
import { managedWeb } from "../testing/managed-web.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import { refuse } from "../verifier.ts";

describeDb("pocket protocol negotiation", () => {
	test("a legacy page keeps app v1 without the new frame; pocket works alone or with approvals", async () => {
		const host = await managedWeb(true, {
			pocket: true,
			plugins: [taskLedger()],
		});
		const target = { socket: host.socketPath };
		const pages: Client[] = [];
		async function open(...features: string[]) {
			const page = await Client.open(target, "owner", [
				APP_PROTOCOL,
				...features,
			]);
			if (!page) throw new Error("connection refused");
			pages.push(page);
			const ready = await page.take(ofType("ready"));
			expect(page.protocol).toBe(APP_PROTOCOL);
			expect(ready.approvals).toBe(
				features.includes(APPROVAL_PROTOCOL) ? true : undefined,
			);
			return page;
		}
		try {
			const old = await open();
			const approvals = await open(APPROVAL_PROTOCOL);
			const pocket = await open("roundtable.pocket.v1");
			const both = await open(APPROVAL_PROTOCOL, "roundtable.pocket.v1");
			const id = crypto.randomUUID();
			const response = await rest(target, `pocket/${id}`, {
				method: "PUT",
				body: "{}",
			});
			expect(response.status).toBe(200);
			for (const page of [pocket, both])
				expect(await page.take(ofType("pocket"))).toEqual({
					type: "pocket",
					ids: [id],
				});
			for (const page of [old, approvals])
				expect(await page.sees(ofType("pocket"), 100)).toBe(false);
		} finally {
			for (const page of pages) page.close();
			await host.close();
		}
	}, 20000);
});

describeDb("disabled notebook", () => {
	for (const legacy of [false, true]) {
		test(`no route or field with opt-in and legacy navigation both ${legacy}`, async () => {
			const other = await pocketHost(legacy, legacy);
			try {
				expect(await other.config()).not.toHaveProperty("pocket");
				expect((await other.request()).status).toBe(404);
			} finally {
				await other.stop();
			}
		});
	}
});

describeDb("private pocket routes", () => {
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	afterAll(async () => app?.stop());

	test("only the opted-in owner task workspace advertises or serves a pocket", async () => {
		expect(() =>
			resolveOptions({
				origin: ORIGIN,
				verifier: () => refuse("no"),
				appearance: { pocket: "true" },
			} as never),
		).toThrow("appearance.pocket must be a boolean");
		expect(await app.config()).toMatchObject({
			taskWorkspace: true,
			pocket: true,
		});
		expect(await app.config("member")).not.toHaveProperty("pocket");
	});

	test("owner, tier, gate, credential and page principal are checked before even a conflict receipt", async () => {
		const id = crypto.randomUUID();
		const saved = await app.put(id, { body: "no sharing" });
		const edit = { version: 2, title: "stale" };
		const missing = await app.request(`/${crypto.randomUUID()}`, "PATCH", edit);
		expect(missing.status).toBe(404);
		const text = await missing.text();
		async function hidden(r: Response) {
			expect([r.status, await r.text()]).toEqual([404, text]);
		}
		for (const who of ["other", "member"]) {
			await hidden(await app.request(`/${id}`, "PATCH", edit, who));
			await hidden(await app.request(`/${id}/archive`, "POST", undefined, who));
		}
		await hidden(
			await app.request(`/${id}`, "PATCH", edit, "owner", {
				"x-task-principal": "pocket-other",
			}),
		);
		expect((await app.page("", "other")).notes).toEqual([]);
		// A create has exactly the same result as if no other owner had used the UUID.
		const own = await app.put(id, { title: "own copy" }, "other");
		expect(own).toMatchObject({ id, body: "", title: "own copy", version: 1 });
		try {
			app.gate(true);
			expect(await app.config()).not.toHaveProperty("pocket");
			await hidden(await app.request(`/${id}`, "PATCH", edit));
			app.gate(false);
			app.state.expires = new Date(0);
			await hidden(await app.request(`/${id}`, "PATCH", edit));
			app.state.expires = undefined;
			app.state.refused = true;
			await hidden(await app.request(`/${id}`, "PATCH", edit));
		} finally {
			app.state.refused = false;
			app.state.expires = undefined;
			app.gate(false);
		}
		expect(await app.put(id)).toEqual(saved);
	});

	test("no oversize, malformed or privileged field is stored", async () => {
		const id = crypto.randomUUID();
		for (const body of [
			{ body: "💡".repeat(16385) },
			{ title: "a".repeat(513) },
			{ body: "x".repeat(500000) },
			{ color: "gold" },
			{ pinned: 1 },
			{ body: "\u0000" },
			{ body: "\ud800" },
			{ tasks: [] },
			{ owner: "another" },
		]) {
			const r = await app.request(`/${id}`, "PUT", body);
			expect(r.status).toBe(400);
			expect(await r.json()).toMatchObject({ error: expect.any(String) });
		}
		for (const q of ["?archived=2", "?limit=0", "?limit=101", "?cursor=bad"])
			expect((await app.request(q)).status).toBe(400);
		const body = "💡".repeat(16384);
		expect((await app.put(id, { body })).body).toBe(body);
	});

	test("open pages receive invalidation IDs, not note contents or another owner's changes", async () => {
		const a = await app.ready(),
			b = await app.ready(),
			other = await app.ready("other"),
			member = await app.ready("member");
		const id = crypto.randomUUID();
		await app.put(id, { body: "secret" });
		for (const page of [a, b])
			expect(await page.take(ofType("pocket"))).toEqual({
				type: "pocket",
				ids: [id],
			});
		await app.post(`${id}/archive`);
		for (const page of [a, b])
			expect(await page.take(ofType("pocket"))).toEqual({
				type: "pocket",
				ids: [id],
			});
		for (const page of [other, member])
			expect(await page.sees(ofType("pocket"), 100)).toBe(false);
		expect(app.state.turns).toBe(0);
	});
});
