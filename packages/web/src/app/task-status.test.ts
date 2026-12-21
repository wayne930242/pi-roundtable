import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	IDENTITY,
	TASK_LEDGER,
	type TaskLedgerView,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { ConfigView, RoomsView, TaskStatusView } from "../api-types.ts";
import { Gate } from "../gate.ts";
import { PersonCharacters } from "../profile/characters.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, ORIGIN, ofType, rest } from "../testing/e-host.ts";
import { admitAs, refuse } from "../verifier.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";

const principal = (who: string) => `web-status-${who}`;
const changed = ofType("task_status_changed");
const secret = 'private-"knight"\n💡';

async function boot({
	ledger = true,
	openCoordinator = true,
	legacyNavigation = false,
} = {}) {
	const dataDir = mkdtempSync(join(tmpdir(), "web-status-"));
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	const gated = new Set<string>();
	const actor = { provider: "status", subject: "owner", name: "Owner" };
	const controls: {
		expiresAt?: Date;
		afterRead?: () => void;
		afterStep?: () => Promise<void>;
		beforeWatch?: () => Promise<void>;
		watch?: () => Promise<void>;
	} = {};
	let turns = 0;
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: crypto.randomUUID() },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`status:${name}`],
				})),
				members: { identities: ["status:member"] },
				admins: { identities: ["status:admin"] },
				provisioning: { app: "admitted" },
			},
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: `Knight ${name}`,
				prompt: `${secret} instructions for ${name}`,
			})),
			coordinator: "guide",
		},
		plugins: [
			...(ledger ? [taskLedger()] : []),
			webConsole({
				dataDir,
				assetDir,
				origin: ORIGIN,
				admission: "access",
				panes: { owner: ["rooms", "profile"], member: ["profile"] },
				appearance: { openCoordinator, legacyNavigation },
				verifier(request) {
					const name = request.headers.get("x-actor");
					if (!name) return refuse("not signed in");
					return name === "owner"
						? admitAs(actor, controls.expiresAt)
						: admitAs({ provider: "status", subject: name, name });
				},
			}),
			{
				name: "status-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async (viewer) => {
							const done = !gated.has(viewer.principalId);
							await controls.afterStep?.();
							return done;
						},
					});
					return {
						events: {
							turnStarted: () => {
								turns++;
							},
						},
					};
				},
			},
		],
	});
	const { services } = host.context;
	const { directory } = services.get(AGENTS);
	// Startup assigns the team's palettes in the background, after seeding the agents.
	const character = await until(
		async () => directory.agent("scout")?.character,
	);
	const service = services.find(TASK_LEDGER);
	const forOwner = service?.forOwner;
	// Count real registrations and pause their return to exercise teardown during the await.
	const watches = new Set<() => void>();
	if (service && forOwner) {
		service.forOwner = (speaker) => {
			const book = forOwner(speaker);
			return {
				...book,
				async statusCards() {
					const rows = await book.statusCards();
					controls.afterRead?.();
					return rows.map((card) => ({
						...card,
						detail: secret,
						tool: secret,
						output: secret,
					}));
				},
				async onStatusChange(listener) {
					await controls.beforeWatch?.();
					const off = await book.onStatusChange(listener);
					watches.add(off);
					await controls.watch?.();
					return () => {
						watches.delete(off);
						off();
					};
				},
			};
		};
	}
	const clients = new Set<Client>();
	function gate(closed: boolean) {
		const id = principal("owner");
		if (closed) gated.add(id);
		else gated.delete(id);
		services.get(WEB_APP).onboarding.changed(id);
	}
	return {
		socket,
		actor,
		controls,
		gate,
		watches,
		character,
		turns: () => turns,
		async book(who = "owner") {
			if (!forOwner) throw new Error("missing ledger");
			return forOwner(await services.get(IDENTITY).speakerFor(principal(who)));
		},
		async connect(who = "owner") {
			const client = await Client.open({ socket }, who);
			if (!client) throw new Error("socket refused");
			clients.add(client);
			return client;
		},
		async ready(who = "owner") {
			const client = await this.connect(who);
			await client.take(ofType("ready"));
			expect(client.frames[0]?.type).toBe("ready");
			return client;
		},
		async config(who = "owner") {
			const response = await rest({ socket }, "config", { who });
			expect(response.status).toBe(200);
			return ((await response.json()) as ConfigView).app;
		},
		async reset() {
			for (const client of clients) client.close();
			await until(async () =>
				[...clients].every((client) => client.closed) && watches.size === 0
					? true
					: undefined,
			);
			clients.clear();
			delete controls.afterRead;
			delete controls.afterStep;
			delete controls.beforeWatch;
			delete controls.watch;
			delete controls.expiresAt;
			actor.subject = "owner";
			gate(false);
		},
		async stop() {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

/** Await the socket's actual gate read, even when it should send no frame. */
async function recheck(app: Awaited<ReturnType<typeof boot>>, closed: boolean) {
	const required = spyOn(Gate.prototype, "required");
	try {
		app.gate(closed);
		await until(async () => required.mock.results[0]?.value);
	} finally {
		required.mockRestore();
	}
}

async function session(book: TaskLedgerView, title: string, agent = "scout") {
	const task = await book.create({ title, description: secret });
	const assigned = await book.change(task, {
		kind: "assign",
		agent,
		handoff: secret,
	});
	const progress = await book.change(assigned, {
		kind: "progress",
		text: secret,
	});
	const linked = await book.change(progress, { kind: "newSession" });
	const id = linked.sessions[0]?.conversationId;
	if (!id) throw new Error("missing session");
	return { id, task: linked };
}

describeDb("task status in the coordinator chat", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterEach(async () => app?.reset());
	afterAll(async () => app?.stop());

	async function snapshot(who = "owner") {
		const response = await rest(
			app,
			`tasks/status?principalId=${principal("owner")}`,
			{ who },
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		return (await response.json()) as TaskStatusView;
	}

	test("only ungated owners discover the workspace and GET their own cards", async () => {
		expect(await app.config()).toMatchObject({
			openCoordinator: true,
			taskWorkspace: true,
		});
		for (const who of ["member", "admin"]) {
			expect(await app.config(who)).not.toHaveProperty("taskWorkspace");
			expect((await rest(app, "tasks/status", { who })).status).toBe(404);
		}
		expect((await rest(app, "tasks/status", { who: "" })).status).toBe(403);
		expect((await rest(app, "tasks/status", { method: "POST" })).status).toBe(
			404,
		);
		expect((await rest(app, "tasks/status/extra")).status).toBe(404);
		app.gate(true);
		expect(await app.config()).not.toHaveProperty("taskWorkspace");
		expect((await rest(app, "tasks/status")).status).toBe(403);
	});

	test("the first card keeps its number when another tab prepares but never starts a second session", async () => {
		const owner = await app.book();
		const first = await session(owner, "");
		await owner.startRun(first.id);
		const cards = async () =>
			(await snapshot()).cards.filter((c) => c.taskId === first.task.id);
		const initial = await cards();
		expect(initial).toHaveLength(1);
		expect(initial[0]?.conversationNumber).toBe(1);
		await owner.change(first.task, { kind: "newSession" });
		expect(await cards()).toEqual(initial);
	});

	test("task captions use ledger order even when a conversation never started", async () => {
		const owner = await app.book();
		const first = await session(owner, "");
		const second = await owner.change(first.task, { kind: "newSession" });
		const third = await owner.change(second, { kind: "newSession" });
		const id = third.sessions[2]?.conversationId;
		if (!id) throw new Error("missing third session");
		await owner.startRun(id);
		await owner.startRun(first.id);
		const cards = (await snapshot()).cards.filter((c) => c.taskId === third.id);
		expect(cards).toHaveLength(2);
		expect(cards[0]).toMatchObject({
			conversationId: id,
			conversationNumber: 3,
			agent: "scout",
			agentDisplayName: "Knight scout",
			title: "",
		});
		expect(cards[1]).toMatchObject({
			conversationId: first.id,
			conversationNumber: 1,
		});
		expect(JSON.stringify(cards)).not.toContain(
			JSON.stringify(secret).slice(1, -1),
		);
	});

	test("the ledger orders started sessions; only display metadata augments its public fields", async () => {
		const owner = await app.book();
		const other = await app.book("other");
		const a = await session(owner, "Résumé ✨");
		const b = await session(owner, "");
		const foreign = await session(other, "Other owner's title");
		await other.startRun(foreign.id);
		const rooms = async () =>
			((await (await rest(app, "rooms")).json()) as RoomsView).rooms.map(
				(r) => r.key,
			);
		const before = await rooms();
		const initial = await snapshot();
		expect(initial.cards.some((c) => c.conversationId === a.id)).toBe(false);
		const run = await owner.startRun(a.id);
		await owner.startRun(b.id);
		const card = (await snapshot()).cards.at(-2);
		await run.update(1, "using-tool");
		const active = (await snapshot()).cards.at(-2);
		expect(active).toMatchObject({
			conversationId: a.id,
			placement: card?.placement,
			placedAt: card?.placedAt,
			revision: 2,
		});
		await run.update(2, "waiting");
		await owner.change(b.task, { kind: "assign", agent: "guide" });
		const rows = (await owner.statusCards()).slice(-2);
		expect(rows.map((r) => r.conversationId)).toEqual([b.id, a.id]);
		const result = await snapshot();
		expect(result.cards.slice(-2)).toEqual(
			rows.map((row) => ({
				...row,
				placedAt: row.placedAt.toISOString(),
				updatedAt: row.updatedAt.toISOString(),
				title: row.taskId === a.task.id ? a.task.title : b.task.title,
				conversationNumber: 1,
				agentDisplayName: "Knight scout",
				character: app.character,
			})),
		);
		expect(result.cards.at(-2)).toMatchObject({
			readOnly: true,
			status: "reassigned",
		});
		expect(JSON.stringify(result)).not.toContain("Other owner's title");
		expect(
			(await snapshot("other")).cards.map((c) => c.conversationId),
		).toEqual((await other.statusCards()).map((c) => c.conversationId));
		expect(await rooms()).toEqual(before);
		expect(app.turns()).toBe(0);
	});

	test("a socket listens before ready, hints only to that owner's sockets and reconciles missed changes on reconnect", async () => {
		const book = await app.book();
		const { id } = await session(book, "Live");
		const a = await app.ready();
		const b = await app.ready();
		const other = await app.ready("other");
		const member = await app.ready("member");
		expect(app.watches.size).toBe(3);
		const run = await book.startRun(id);
		for (const client of [a, b])
			expect(await client.take(changed)).toEqual({
				type: "task_status_changed",
			});
		const first = (await snapshot()).cards.find((c) => c.conversationId === id);
		a.close();
		b.close();
		await until(async () => (app.watches.size === 1 ? true : undefined));
		await run.update(1, "writing");
		const back = await app.ready();
		const cards = (await snapshot()).cards.filter(
			(c) => c.conversationId === id,
		);
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({
			status: "writing",
			revision: 2,
			placement: first?.placement,
		});
		await run.finish(2, "blocked");
		expect(await back.take(changed)).toEqual({ type: "task_status_changed" });
		expect((await snapshot()).cards.at(-1)).toMatchObject({
			conversationId: id,
			status: "blocked",
			revision: 3,
		});
		for (const client of [other, member])
			expect(client.frames.filter(changed)).toEqual([]);
	});

	test("closing the gate releases the listener and reopening it resubscribes before the gate frame", async () => {
		const book = await app.book();
		const { id } = await session(book, "Gated");
		const client = await app.ready();
		expect(app.watches.size).toBe(1);
		app.gate(true);
		expect((await client.take(ofType("gate"))).steps).toHaveLength(1);
		expect(app.watches.size).toBe(0);
		const gated = await app.ready();
		const run = await book.startRun(id);
		expect(app.watches.size).toBe(0);
		app.gate(false);
		for (const page of [client, gated]) {
			expect((await page.take(ofType("gate"))).steps).toEqual([]);
			expect(page.frames.filter(changed)).toEqual([]);
		}
		expect(app.watches.size).toBe(2);
		await run.update(1, "writing");
		for (const page of [client, gated]) await page.take(changed);
	});

	for (const closed of [true, false]) {
		test(`a late step read cannot undo a gate ${closed ? "closure" : "opening"} for ready or the snapshot`, async () => {
			app.gate(!closed);
			const held = Promise.withResolvers<void>();
			app.controls.afterStep = () => {
				delete app.controls.afterStep;
				return held.promise;
			};
			const client = await app.connect();
			try {
				await until(async () => !app.controls.afterStep || undefined);
				await recheck(app, closed);
			} finally {
				held.resolve();
			}
			const ready = await client.take(ofType("ready"));
			const response = await rest(app, "tasks/status");
			expect({
				owed: ready.gate?.map((step) => step.id),
				watches: app.watches.size,
				snapshot: response.status,
			}).toEqual({
				owed: closed ? ["ready"] : undefined,
				watches: closed ? 0 : 1,
				snapshot: closed ? 403 : 200,
			});
			expect(client.frames.filter(ofType("gate"))).toEqual([]);
		});
	}

	test("ready waits for the new registration when the gate opens during the character lookup", async () => {
		const character = Promise.withResolvers<void>();
		const register = Promise.withResolvers<void>();
		let reading = false;
		let registrations = 0;
		const lookup = spyOn(
			PersonCharacters.prototype,
			"of",
		).mockImplementationOnce(async () => {
			reading = true;
			await character.promise;
			return undefined;
		});
		app.gate(true);
		app.controls.beforeWatch = () => {
			registrations++;
			return register.promise;
		};
		try {
			const client = await app.connect();
			await until(async () => reading || undefined);
			app.gate(false);
			await until(async () => registrations === 1 || undefined);
			// Replace the pending watch before either registration can finish.
			await recheck(app, true);
			app.gate(false);
			await until(async () => registrations === 2 || undefined);
			character.resolve();
			expect(await client.sees(ofType("ready"), 100)).toBe(false);
			expect(app.watches.size).toBe(0);
			register.resolve();
			expect((await client.take(ofType("ready"))).gate).toBeUndefined();
			expect(client.frames[0]?.type).toBe("ready");
			expect(client.frames.filter(ofType("gate"))).toEqual([]);
			expect(app.watches.size).toBe(1);
			const book = await app.book();
			await book.startRun((await session(book, "Immediately after ready")).id);
			expect(await client.take(changed)).toEqual({
				type: "task_status_changed",
			});
		} finally {
			character.resolve();
			register.resolve();
			lookup.mockRestore();
		}
	});

	for (const phase of ["connect", "unlock"]) {
		test(`a temporary subscription failure on ${phase} allows a fresh connection and snapshot`, async () => {
			let failed = false;
			app.controls.beforeWatch = async () => {
				failed = true;
				throw new Error("temporary subscription failure");
			};
			app.gate(phase === "unlock");
			const client = await app.connect();
			if (phase === "unlock") {
				expect((await client.take(ofType("ready"))).gate).toHaveLength(1);
				app.gate(false);
			}
			await until(async () => failed || undefined);
			expect((await until(async () => client.closed, 1500)).code).toBe(1011);
			expect(client.frames.filter(ofType("gate"))).toEqual([]);
			if (phase === "connect") expect(client.frames).toEqual([]);
			expect(app.watches.size).toBe(0);
			delete app.controls.beforeWatch;
			const book = await app.book();
			const { id } = await session(book, "Missed while reconnecting");
			const run = await book.startRun(id);
			const back = await app.ready();
			expect((await snapshot()).cards.at(-1)?.conversationId).toBe(id);
			await run.finish(1, "idle");
			await back.take(changed);
		});
	}

	test("a disconnect while the registration is returning cancels it without opening a snapshot gap", async () => {
		const held = Promise.withResolvers<void>();
		app.controls.watch = () => held.promise;
		const client = await app.connect();
		try {
			await until(
				async () => app.watches.size || client.frames.length || undefined,
			);
			expect(app.watches.size).toBe(1);
			expect(client.frames).toEqual([]);
			client.close();
			await until(async () => client.closed);
		} finally {
			held.resolve();
		}
		await until(async () => (app.watches.size === 0 ? true : undefined));
	});

	for (const reason of ["principal", "expiry", "gate"]) {
		test(`prevents delivery if ${reason} changes during a read`, async () => {
			const deadline = new Date(Date.now() + 60_000);
			app.controls.expiresAt = deadline;
			let reached = false;
			app.controls.afterRead = () => {
				reached = true;
				if (reason === "principal") app.actor.subject = "other";
				if (reason === "expiry") deadline.setTime(0);
				if (reason === "gate") app.gate(true);
			};
			const response = await rest(app, "tasks/status");
			expect(reached).toBe(true);
			expect([403, 404]).toContain(response.status);
			expect(await response.text()).not.toContain("cards");
		});
	}

	for (const reason of ["principal", "expiry", "refusal"]) {
		test(`rechecks ${reason} on a hint without waiting for a client frame or the timer`, async () => {
			const book = await app.book();
			const { id } = await session(book, "Revoked");
			const deadline = new Date(Date.now() + 60_000);
			app.controls.expiresAt = deadline;
			const client = await app.ready();
			expect(app.watches.size).toBe(1);
			if (reason === "expiry") deadline.setTime(0);
			else app.actor.subject = reason === "principal" ? "other" : "unknown";
			await book.startRun(id);
			await until(async () => (app.watches.size === 0 ? true : undefined));
			expect(client.frames.filter(changed)).toEqual([]);
		});
	}
});

describeDb("socket identity on a real host", () => {
	for (const ledger of [false, true]) {
		test(`ledger=${ledger}: a relink requires a fresh upgrade before another write`, async () => {
			const app = await boot({ ledger });
			try {
				const first = await app.ready();
				app.actor.subject = "other";
				const room = "app:agent.guide";
				const note = { type: "send", mode: "note", room, text: "hello" };
				first.send({ ...note, id: "old" });
				await until(
					async () => first.closed ?? first.frames.find(ofType("accepted")),
				);
				expect(first.frames.filter(ofType("accepted"))).toEqual([]);
				expect(first.closed?.code).toBe(4401);
				expect(app.watches.size).toBe(0);
				const fresh = await app.connect();
				const other = principal("other");
				expect((await fresh.take(ofType("ready"))).principal).toBe(other);
				expect(app.watches.size).toBe(ledger ? 1 : 0);
				fresh.send({ ...note, id: "new" });
				const accepted = await fresh.take(ofType("accepted"));
				expect(accepted.message.principalId).toBe(other);
			} finally {
				await app.reset();
				await app.stop();
			}
		});
	}
});

describeDb("hosts without a task workspace", () => {
	test("without a ledger, repeated gate checks during character lookup never overtake ready", async () => {
		const app = await boot({ ledger: false });
		const character = Promise.withResolvers<void>();
		const lookup = spyOn(
			PersonCharacters.prototype,
			"of",
		).mockImplementationOnce(async () => {
			await character.promise;
			return undefined;
		});
		try {
			app.gate(true);
			const client = await app.connect();
			await until(async () => lookup.mock.calls.length || undefined);
			await recheck(app, true);
			character.resolve();
			const ready = await client.take(ofType("ready"));
			expect(client.frames[0]?.type).toBe("ready");
			expect(ready.gate?.map((step) => step.id)).toEqual(["ready"]);
			await recheck(app, true);
			app.gate(false);
			expect((await client.take(ofType("gate"))).steps).toEqual([]);
			expect(client.frames.filter(ofType("gate"))).toHaveLength(1);
			client.close();
		} finally {
			character.resolve();
			lookup.mockRestore();
			await app.stop();
		}
	}, 30_000);

	test("legacy navigation preserves the ledger only for admitted owners", async () => {
		const app = await boot({ legacyNavigation: true });
		try {
			expect(await app.config()).toMatchObject({
				openCoordinator: true,
				taskWorkspace: true,
				legacyNavigation: true,
			});
			expect((await rest(app, "tasks/status")).status).toBe(200);
			for (const who of ["member", "admin"]) {
				expect(await app.config(who)).not.toHaveProperty("legacyNavigation");
				expect((await rest(app, "tasks/status", { who })).status).toBe(404);
			}
			app.gate(true);
			expect(await app.config()).not.toHaveProperty("legacyNavigation");
		} finally {
			await app.stop();
		}
	}, 30_000);

	for (const off of [
		{ ledger: false },
		{ openCoordinator: false },
		{ ledger: false, legacyNavigation: true },
		{ openCoordinator: false, legacyNavigation: true },
	]) {
		test(`${JSON.stringify(off)} keeps the old config, socket and rooms`, async () => {
			const app = await boot(off);
			try {
				expect(await app.config()).not.toHaveProperty("legacyNavigation");
				expect(await app.config()).not.toHaveProperty("taskWorkspace");
				expect((await rest(app, "tasks/status")).status).toBe(404);
				expect(
					(await rest(app, "rooms/app%3Aagent.guide/messages")).status,
				).toBe(200);
				const client = await app.ready();
				if (off.openCoordinator === false) {
					const book = await app.book();
					await book.startRun((await session(book, "Hidden")).id);
				}
				expect(app.watches.size).toBe(0);
				expect(client.frames.filter(changed)).toEqual([]);
				client.close();
			} finally {
				await app.stop();
			}
		}, 30_000);
	}
});
