import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Logger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { ADA, ADA_DISCORD } from "../testing/app-host.ts";
import { Client, ofType, rest } from "../testing/e-host.ts";
import { barrier, single } from "../testing/managed-web.ts";
import { calling, notebookHost } from "../testing/notebook-host.ts";
import {
	entry,
	principal,
	testKey,
	type VaultHost,
	vaultHost,
} from "../testing/vault-host.ts";
import { vaultService } from "../testing/vault-service.ts";
import {
	type Card,
	press,
	taskTurn,
	type Uses,
	vaultTurn,
	waiting,
} from "../testing/vault-turn.ts";

const keyFile = testKey();
let local: Awaited<ReturnType<typeof vaultService>>;
let app: VaultHost;
async function create() {
	const note = crypto.randomUUID();
	await app.call(`${note}/vault`, "PUT", entry);
	return note;
}
const history = (note: string, cursor?: string) =>
	app.call(
		`uses?note=${note}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
	) as Promise<Uses>;
const one = async (id: string) =>
	((await app.call(`uses?use=${id}`)) as { use: Card }).use;
async function begin(note: string, turn = vaultTurn(app), op: object = {}) {
	const answer = turn.run(note, op);
	const card = await waiting(app, note);
	return { turn, card, answer };
}

describeDb("a vault use", () => {
	beforeAll(async () => {
		app = await vaultHost();
		const directory = app.agents.directory;
		if (
			!(
				"createAgent" in directory &&
				typeof directory.createAgent === "function"
			)
		)
			throw new Error("expected a database-backed directory");
		await directory.createAgent({
			name: "reborn",
			displayName: "Reader",
			prompt: "Read.",
		});
		local = await vaultService();
		expect(
			(await app.request("/uses", "GET", undefined, "owner", principal)).status,
		).toBe(200);
	}, 20000);
	afterAll(async () => {
		await app?.stop();
		await local?.close();
	});

	test("only a matching login, operation digest and fresh press can spend consent; two devices send once", async () => {
		const note = await create();
		const page = await app.ready();
		const before = local.requests.length;
		const { turn, card, answer } = await begin(note);
		expect(turn.waits()).toBe(1);
		expect(await page.take(ofType("pocket"))).toEqual({
			type: "pocket",
			ids: [note],
			uses: true,
		});
		expect(card).toMatchObject({
			work: { kind: "direct" },
			agent: "guide",
			method: "GET",
			host: entry.host,
			ask: {
				path: "/service?query=made-up",
				purpose: "check service",
				body: null,
				contentType: null,
			},
		});
		expect((await app.request("/uses")).status).toBe(404);
		expect(
			(
				await app.request(
					`/uses/${card.id}`,
					"POST",
					{ decision: "once", digest: card.ask.digest },
					"other",
					principal,
				)
			).status,
		).toBe(404);
		await app.call(
			`uses/${card.id}`,
			"POST",
			{ decision: "once", digest: "0".repeat(64) },
			409,
		);
		expect(local.requests).toHaveLength(before);
		const responses = await Promise.all(
			[1, 2].map(() =>
				app.request(
					`/uses/${card.id}`,
					"POST",
					{ decision: "once", digest: card.ask.digest },
					"owner",
					principal,
				),
			),
		);
		expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(await answer).toContain("made-up answer");
		expect(local.requests.slice(before)).toEqual([card.ask.path]);
		expect(await one(card.id)).toMatchObject({
			state: "answered",
			httpStatus: 200,
		});
		expect((await history(note)).uses[0]).not.toHaveProperty("ask");
		expect(
			JSON.stringify(
				await app.sql`SELECT * FROM web_vault_uses WHERE note_id=${note}`,
			),
		).not.toMatch(/made-up|check service/);
		await turn.end();
		page.close();
	});

	test("invalid paths need percent encoding and the card keeps the purpose on one line", async () => {
		const note = await create();
		const turn = vaultTurn(app);
		const bad = turn.run(note, { path: "/orders?m=\u202e&21=di&id=99" });
		try {
			expect(
				await Promise.race([bad, waiting(app, note).then(() => "card")]),
			).toContain("percent-encode");
		} finally {
			await turn.end();
		}
		const next = await begin(note, vaultTurn(app), {
			purpose: `  read\r\n\n\u2028\u2029${" ".repeat(99)}\u3000\u2800orders  `,
		});
		try {
			expect(next.card.ask.purpose).toBe("read orders");
		} finally {
			await next.turn.end();
			await next.answer;
		}
	});

	test("expired waiting rows do not take up the owner's three places", async () => {
		const note = await create();
		await app.sql`INSERT INTO web_vault_uses (team_id,owner_id,id,note_id,content_version,boot,agent,method,host,digest,state,expires_at)
			SELECT ${app.team},'pocket-owner',gen_random_uuid(),${note},1,gen_random_uuid(),'guide','GET',${entry.host},'digest','waiting',now()-interval '1 second' FROM generate_series(1,3)`;
		const fresh = await begin(note);
		await press(app, fresh.card, "decline");
		await fresh.answer;
		await fresh.turn.end();
	});

	test("Stop removes the grant immediately but marks an answer already on its way withheld, not signed out", async () => {
		const note = await create();
		const { card, turn, answer } = await begin(note);
		const reply = barrier();
		local.options.beforeReply = reply.wait;
		try {
			await press(app, card, "work");
			await reply.reached;
			await app.call(`uses/${card.id}/stop`, "POST");
			expect((await one(card.id)).consent).toBeUndefined();
			reply.release();
			expect(await answer).toContain("withheld: stopped");
			expect(await one(card.id)).toMatchObject({
				state: "withheld",
				why: "stopped",
				httpStatus: 200,
			});
			const fresh = await begin(note, turn);
			expect(fresh.card).not.toHaveProperty("previousWithheld");
			await press(app, fresh.card, "decline");
			await fresh.answer;
		} finally {
			reply.release();
			local.options.beforeReply = async () => {};
			await turn.end();
		}
	});

	test("a decline is final for that note in this turn; bad requests never create a card", async () => {
		const note = await create();
		const turn = vaultTurn(app);
		for (const extra of [
			{ host: "other.test" },
			{ path: "//other.test" },
			{ purpose: "" },
			{ purpose: "a".repeat(301) },
			{ want: "status" },
			{ method: "GET", body: "data" },
		])
			expect(await turn.run(note, extra)).toContain("Invalid");
		expect((await history(note)).uses).toHaveLength(0);
		const { card, answer } = await begin(note, turn);
		expect(await turn.run(note)).toContain("waiting");
		await press(app, card, "decline");
		expect(await answer).toContain("declined");
		expect(await turn.run(note)).toContain("declined");
		expect((await history(note)).uses).toHaveLength(1);
		await turn.end();
	});

	test("a turn cannot open an eleventh card and an owner cannot have four waiting at once", async () => {
		const active = [];
		for (let n = 0; n < 3; n++) active.push(await begin(await create()));
		expect(await vaultTurn(app).run(await create())).toContain("waiting");
		for (const { turn, card, answer } of active) {
			await press(app, card, "decline");
			await answer;
			await turn.end();
		}
		const turn = vaultTurn(app);
		for (let n = 0; n < 10; n++) {
			const { card, answer } = await begin(await create(), turn);
			await press(app, card, "decline");
			await answer;
		}
		expect(await turn.run(await create())).toContain("ten");
		await turn.end();
	}, 15000);

	test("approval for this work is for twenty reads only, each recorded; older pages contain no paths", async () => {
		const note = await create();
		const { turn, card, answer } = await begin(note);
		await press(app, card, "work");
		await answer;
		for (let n = 2; n <= 20; n++) {
			expect(await turn.run(note, { path: `/read/${n}` })).toContain(
				"made-up answer",
			);
			if (n === 2) {
				const live = (await app.call("uses")) as Uses;
				expect(live.uses[0]?.consent?.requests).toMatchObject([
					{ method: "GET", state: "answered" },
					{ method: "GET", path: "/read/2", state: "answered" },
				]);
			}
		}
		const first = await history(note);
		expect(first.uses).toHaveLength(10);
		expect(first.next).toBeTruthy();
		const second = await history(note, first.next ?? "");
		expect(second.uses).toHaveLength(10);
		expect(second.next).toBeNull();
		expect(new Set([...first.uses, ...second.uses].map((u) => u.id)).size).toBe(
			20,
		);
		expect(JSON.stringify([first, second])).not.toMatch(
			/\/read\/|purpose|digest|consent/,
		);
		const next = await begin(note, turn);
		await press(app, next.card, "decline");
		await next.answer;
		await turn.end();
	}, 15000);

	test("writes always ask, a wide write is refused, and Stop and end both remove a work grant", async () => {
		const note = await create();
		const first = await begin(note);
		await press(app, first.card, "work");
		await first.answer;
		const write = await begin(note, first.turn, {
			method: "POST",
			body: "private body",
			contentType: "text/plain",
		});
		expect(write.card.ask).toMatchObject({
			body: "private body",
			contentType: "text/plain",
		});
		await press(app, write.card, "work", 400);
		await press(app, write.card);
		await write.answer;
		await app.call(`uses/${first.card.id}/stop`, "POST");
		const next = await begin(note, first.turn);
		await press(app, next.card, "work");
		await next.answer;
		await first.turn.end();
		expect(((await app.call("uses")) as Uses).uses).toEqual([]);
		expect(
			JSON.stringify(
				await app.sql`SELECT * FROM web_vault_uses WHERE note_id=${note}`,
			),
		).not.toContain("private body");
	});

	test("a withheld answer ends the grant and the next card explains why; transport failure is not an answer", async () => {
		const note = await create();
		const { turn, card, answer } = await begin(note);
		await press(app, card, "work");
		await answer;
		const hidden = await turn.run(note, { path: "/echo" });
		expect(hidden).not.toContain(entry.content);
		expect(hidden).toContain("withheld");
		const next = await begin(note, turn, { path: "/lost" });
		expect(next.card).toHaveProperty("previousWithheld", true);
		await press(app, next.card);
		expect(await next.answer).toContain("may have arrived");
		local.options.beforeDns = async () => {
			throw new Error(entry.content);
		};
		try {
			const failed = await begin(note, turn);
			await press(app, failed.card);
			expect(await failed.answer).toContain("not sent");
		} finally {
			local.options.beforeDns = async () => {};
		}
		expect((await history(note)).uses.map((u) => u.state)).toEqual([
			"failed",
			"unknown",
			"withheld",
			"answered",
		]);
		await turn.end();
	});

	test("only the latest service answer decides the sensitive warning, across turns and intervening non-answers", async () => {
		const note = await create();
		const first = await begin(note, vaultTurn(app), { path: "/echo" });
		await press(app, first.card);
		expect(await first.answer).toContain("withheld");
		await first.turn.end();
		for (const state of ["declined", "expired", "dropped", "failed"] as const) {
			const { turn, card, answer } = await begin(note);
			try {
				expect(card).toHaveProperty("previousWithheld", true);
				if (state === "declined") await press(app, card, "decline");
				if (state === "expired") {
					await app.sql`UPDATE web_vault_uses SET expires_at=now()-interval '1 second' WHERE id=${card.id}`;
					await press(app, card, "once", 409);
				}
				if (state === "dropped") await turn.end();
				if (state === "failed") {
					local.options.beforeDns = async () => {
						throw new Error("unreachable");
					};
					await press(app, card);
				}
				await answer;
				expect((await one(card.id)).state).toBe(state);
			} finally {
				local.options.beforeDns = async () => {};
				await turn.end();
			}
		}
		const sent = await begin(note);
		expect(sent.card).toHaveProperty("previousWithheld", true);
		await press(app, sent.card);
		expect(await sent.answer).toContain("made-up answer");
		await sent.turn.end();
		for (const why of [null, "too-large", "not-text", "login", "changed"]) {
			if (why)
				await app.sql`UPDATE web_vault_uses SET state='withheld',why=${why} WHERE id=${sent.card.id}`;
			const next = await begin(note);
			try {
				expect(next.card).not.toHaveProperty("previousWithheld");
			} finally {
				await next.turn.end();
				await next.answer;
			}
		}
	});

	for (const why of [
		"ended",
		"stopped",
		"changed",
		"archived",
		"revoked",
		"expired",
		"reassigned",
		"login",
	] as const)
		test(`a press after ${why} sends nothing`, async () => {
			const note = await create();
			const before = local.requests.length;
			const work = await taskTurn(app);
			const { card, answer } = await begin(note, work);
			switch (why) {
				case "ended":
					await work.end();
					break;
				case "stopped":
					work.controller.abort();
					break;
				case "changed":
					await app.call(`${note}/vault`, "PATCH", {
						contentVersion: 1,
						write: false,
					});
					break;
				case "archived":
					await app.post(`${note}/archive`);
					break;
				case "revoked":
					await app.call(`${note}/vault`, "DELETE");
					break;
				case "expired":
					await app.sql`UPDATE web_vault_uses SET expires_at=now()-interval '1 second' WHERE id=${card.id}`;
					break;
				case "reassigned":
					await app.book.change(work.task, { kind: "assign", agent: "reborn" });
					break;
				case "login": {
					const dns = barrier();
					local.options.beforeDns = dns.wait;
					const pending = app.request(
						`/uses/${card.id}`,
						"POST",
						{ decision: "once", digest: card.ask.digest },
						"owner",
						principal,
					);
					await dns.reached;
					app.state.refused = true;
					dns.release();
					try {
						expect((await pending).status).toBe(404);
					} finally {
						app.state.refused = false;
						local.options.beforeDns = async () => {};
					}
					break;
				}
			}
			if (why !== "login") await press(app, card, "once", 409);
			expect(await answer).not.toContain("made-up answer");
			expect(await one(card.id)).toMatchObject(
				why === "expired" ? { state: "expired" } : { state: "dropped", why },
			);
			expect(local.requests).toHaveLength(before);
			await work.end();
		});
	test("revocation during name resolution wins; reassignment during the request withholds the answer", async () => {
		const note = await create();
		const before = local.requests.length;
		const first = await begin(note);
		const dns = barrier();
		local.options.beforeDns = dns.wait;
		try {
			const decision = press(app, first.card, "once", 409);
			await dns.reached;
			await app.call(`${note}/vault`, "DELETE");
			dns.release();
			await decision;
			await first.answer;
			expect(local.requests).toHaveLength(before);
		} finally {
			dns.release();
			local.options.beforeDns = async () => {};
			await first.turn.end();
		}
		const task = await taskTurn(app);
		const second = await begin(await create(), task);
		const reply = barrier();
		local.options.beforeReply = reply.wait;
		try {
			const decision = press(app, second.card);
			await reply.reached;
			await app.book.change(task.task, { kind: "assign", agent: "reborn" });
			reply.release();
			await decision;
			expect(await second.answer).not.toContain("made-up answer");
			expect(await one(second.card.id)).toMatchObject({
				state: "withheld",
				why: "reassigned",
			});
		} finally {
			reply.release();
			local.options.beforeReply = async () => {};
			await task.end();
		}
	});

	test("the original login is rechecked before spending a wide consent", async () => {
		const note = await create();
		const first = await begin(note);
		await press(app, first.card, "work");
		await first.answer;
		const before = local.requests.length;
		app.state.refused = true;
		try {
			expect(await first.turn.run(note)).not.toContain("made-up answer");
		} finally {
			app.state.refused = false;
		}
		expect(local.requests).toHaveLength(before);
		expect((await one(first.card.id)).consent).toBeUndefined();
		await first.turn.end();
	});

	test("restart drops old waits and leaves uncertain sends unknown, without replay", async () => {
		const note = await create();
		const team = app.team;
		const before = local.requests.length;
		for (const state of ["waiting", "sending"])
			await app.sql`INSERT INTO web_vault_uses (team_id,owner_id,id,note_id,content_version,boot,agent,method,host,digest,state,expires_at) VALUES (${team},'pocket-owner',${crypto.randomUUID()},${note},1,${crypto.randomUUID()},'guide','GET',${entry.host},'digest',${state},now()+interval '5 minutes')`;
		await app.stop();
		app = await vaultHost({ team });
		expect((await history(note)).uses).toMatchObject([
			{ state: "unknown" },
			{ state: "dropped", why: "restart" },
		]);
		expect(local.requests).toHaveLength(before);
	});
});

describeDb("the real notebook tool", () => {
	beforeAll(async () => {
		local = await vaultService();
	});
	afterAll(async () => local?.close());
	test("a real model turn, even in YOLO, waits for the card; no value in answers, frames, logs, database or session files", async () => {
		const logs: unknown[] = [];
		const log = (...line: unknown[]) => {
			logs.push(line);
		};
		const logger: Logger = {
			debug: log,
			info: log,
			warn: log,
			error: log,
			fatal: log,
			child: () => logger,
		};
		const host = await notebookHost(true, true, "faux", { keyFile, logger });
		const responses: unknown[] = [];
		const page = await Client.open(host.at, "owner", [
			"roundtable.app.v1",
			"roundtable.pocket.v1",
		]);
		if (!page) throw new Error("no notebook page");
		try {
			await page.take(ofType("ready"));
			const request = async (path: string, method = "GET", body?: object) => {
				const response = await rest(host.at, path, {
					method,
					headers: { "x-task-principal": ADA_DISCORD },
					...(body && { body: JSON.stringify(body) }),
				});
				expect(response.status).toBe(200);
				const data = await response.json();
				responses.push(data);
				return data;
			};
			const id = crypto.randomUUID();
			await request(`pocket/${id}/vault`, "PUT", entry);
			await request(`rooms/${encodeURIComponent(single)}/mode`, "PUT", {
				yolo: true,
			});
			const next = barrier();
			const reading = barrier();
			const reply = barrier();
			local.options.beforeReply = reply.wait;
			const turn = host.play([
				() => calling("use", { id, path: "/ok", purpose: "check account" }),
				async () => {
					await reading.wait();
					return calling("use", { id, path: "/echo", purpose: "read orders" });
				},
				async () => {
					await next.wait();
					return calling("use", { id, path: "/ok", purpose: "confirm orders" });
				},
			]);
			const before = local.requests.length;
			const run = host.during(() => host.say(ADA));
			const card = async () =>
				until(async () =>
					((await request("pocket/uses")) as Uses).uses.find(
						(u) => u.state === "waiting",
					),
				);
			const first = await card();
			expect(local.requests).toHaveLength(before);
			await request(`pocket/uses/${first.id}`, "POST", {
				decision: "work",
				digest: first.ask.digest,
			});
			await reply.reached;
			try {
				expect(
					((await request("pocket/uses")) as Uses).uses[0]?.consent?.requests,
				).toHaveLength(1);
				host.say(ADA, "Check another account.");
				// The consent is over at once; the request already sent stays listed until it ends.
				await until(
					async () =>
						((await request("pocket/uses")) as Uses).uses.every(
							(u) => !u.consent,
						) || undefined,
				);
			} finally {
				reply.release();
				local.options.beforeReply = async () => {};
				reading.release();
			}
			const fresh = await card();
			expect(fresh).not.toHaveProperty("previousWithheld");
			expect(turn.answers[0]).toContain("made-up answer");
			expect(local.requests).toHaveLength(before + 1);
			await request(`pocket/uses/${fresh.id}`, "POST", {
				decision: "work",
				digest: fresh.ask.digest,
			});
			await next.reached;
			next.release();
			const second = await card();
			expect(second).toHaveProperty("previousWithheld", true);
			host.say(ADA, "OK");
			expect((await card()).id).toBe(second.id);
			expect(local.requests).toHaveLength(before + 2);
			await request(`pocket/uses/${second.id}`, "POST", {
				decision: "once",
				digest: second.ask.digest,
			});
			await run;
			expect(turn.answers[0]).toContain("made-up answer");
			expect(turn.answers[1]).toContain("withheld");
			expect(turn.answers[2]).toContain("made-up answer");
			await page.take((f) => f.type === "pocket" && "uses" in f);
			const dir = dirname(host.socketPath);
			const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
				.filter((name) => name.endsWith(".jsonl"))
				.map((name) => readFileSync(join(dir, name), "utf8"));
			expect(files.join("\n")).toContain("notebook_use");
			const rows = [];
			for (const {
				tablename,
			} of await host.sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`) {
				if (!/^[a-z_0-9]+$/.test(tablename))
					throw new Error("unexpected test table");
				rows.push(
					await host.sql.unsafe(
						`SELECT row_to_json(t)::text AS row FROM "${tablename}" t`,
					),
				);
			}
			for (const part of [
				turn,
				responses,
				page.frames,
				host.client.frames,
				logs,
				rows,
				files,
			])
				expect(JSON.stringify(part).includes(entry.content)).toBe(false);
		} finally {
			page.close();
			await host.close();
		}
	}, 30000);
});
