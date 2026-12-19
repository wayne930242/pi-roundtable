import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import {
	AGENTS,
	type ChannelKey,
	definePlugin,
	migrateDatabase,
	type TurnRequest,
} from "pi-roundtable";
import {
	describeDb,
	type TestHost,
	testDatabaseUrl,
	testHost,
} from "pi-roundtable/testing";
import {
	admitAs,
	type ConfigView,
	refuse,
	WEB_APP,
	webConsole,
} from "pi-roundtable-web";
import { fakeContextForge } from "../testing/fake-contextforge.ts";
import { CONNECTOR_ADD_REQUESTS } from "./connector-tools.ts";
import { CONNECTORS, mcpConnectors } from "./connectors-plugin.ts";

/** The test host's owner, as `testHost` admits her. */
const ADA = {
	speaker: {
		id: "100000000000000001",
		name: "Ada",
		tier: "owner" as const,
		principalId: "100000000000000001",
	},
};

const UPSTREAM = "https://mcp.example.test/mcp/tok-5be1d0a7";

// Runs against a real PostgreSQL, only when ROUNDTABLE_TEST_DATABASE_URL is set.
describeDb("the connector tools on a host", () => {
	const cf = fakeContextForge();
	let running: TestHost | undefined;

	afterEach(async () => {
		await running?.stop();
		running = undefined;
	});
	afterAll(() => cf.stop());

	async function boot() {
		const plugin = mcpConnectors({
			contextForge: {
				url: cf.url,
				jwtSecret: "secret",
				user: "admin@example.com",
			},
			resyncIntervalMs: 0,
		});
		await migrateDatabase(testDatabaseUrl, [plugin]);
		const sql = new SQL(testDatabaseUrl);
		await sql`DELETE FROM owner_connectors`;
		await sql.close();
		cf.reset();
		cf.upstream[UPSTREAM] = ["search", "get-page"];
		running = await testHost({ plugins: [plugin] });
		await running.context.services.get(CONNECTORS).add({
			name: "notion",
			url: UPSTREAM,
			description: "Pages in the owner's Notion",
		});
		return running;
	}

	test("list, the remove card and remove itself name the host, never the URL", async () => {
		const host = await boot();
		const listed = await host.runTool("connector_list", {}, ADA);
		expect(listed).toContain("notion (https://mcp.example.test/…)");
		expect(listed).toContain("2 tools");
		expect(listed).not.toContain("tok-5be1d0a7");
		const card = await host.hold("connector_remove", { name: "notion" }, ADA);
		expect(JSON.stringify(card)).toContain(
			"remove connector notion (https://mcp.example.test/…)",
		);
		expect(JSON.stringify(card)).not.toContain("tok-5be1d0a7");
		const removed = await host.runTool(
			"connector_remove",
			{ name: "notion" },
			ADA,
		);
		expect(removed).toContain("Removed connector notion");
		expect(host.context.services.get(CONNECTORS).list()).toEqual([]);
		// The gateway and the virtual server went with it, as the connectors page removes them.
		expect(cf.requests.some((r) => r.startsWith("DELETE /gateways/"))).toBe(
			true,
		);
		expect(cf.requests.some((r) => r.startsWith("DELETE /servers/"))).toBe(
			true,
		);
	});

	test("an unknown name is refused with the names there are", async () => {
		const host = await boot();
		expect(
			await host.runTool("connector_remove", { name: "nope" }, ADA),
		).toContain("The connectors are: notion.");
	});

	test("without the web console, add sends the owner to the Discord command", async () => {
		const host = await boot();
		const out = await host.runTool("connector_add", { name: "drive" }, ADA);
		expect(out).toContain("/roundtable connector add");
	});

	test("a member's turn may not add or remove", async () => {
		const host = await boot();
		const member = {
			id: "200000000000000002",
			name: "Bo",
			tier: "member" as const,
			principalId: "200000000000000002",
		};
		for (const [name, args] of [
			["connector_remove", { name: "notion" }],
			["connector_add", { name: "drive" }],
		] as const)
			expect(await host.runTool(name, args, { speaker: member })).toContain(
				"owner",
			);
		expect(host.context.services.get(CONNECTORS).list()).toHaveLength(1);
	});
});

// Exercise the actual plugin pair: the two packages share the service id, not its declaration.
describeDb("one-time connector cards in the primary chat", () => {
	const origin = "https://web.example.test";
	const owner = "linkcard-ada";
	const second = "linkcard-bea";
	const room = "chat:agent.scout";
	const page = "rooms/connector-requests";
	const forge = fakeContextForge();
	let host: TestHost;
	let dataDir: string;
	let party: boolean;
	let turns: TurnRequest[];
	let socket: WebSocket | undefined;
	let readable: boolean;
	let roles: string[];
	let beforeGrant: (() => Promise<void>) | undefined;
	let beforeButtons: (() => Promise<void>) | undefined;
	const thread = `thread.${crypto.randomUUID()}`;

	afterAll(() => forge.stop());
	afterEach(async () => {
		socket?.close();
		socket = undefined;
		try {
			if (forge.gateways.size)
				await host.context.services.get(CONNECTORS).remove("cardnotes");
			if (host) {
				await host.context.database()`DELETE FROM web_connector_add_requests WHERE requested_by=${owner}`;
				await host.context.database()`DELETE FROM web_threads WHERE id=${thread}`;
			}
		} finally {
			await host?.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	async function until(ready: () => boolean) {
		const deadline = Date.now() + 4000;
		while (!ready()) {
			if (Date.now() > deadline) throw new Error("no app update arrived");
			await Bun.sleep(20);
		}
	}

	async function boot(openCoordinator = true) {
		dataDir = mkdtempSync(join(tmpdir(), "web-add-card-"));
		const assetDir = join(dataDir, "assets");
		mkdirSync(assetDir);
		writeFileSync(join(assetDir, "index.html"), "<html>console</html>");
		forge.reset();
		forge.upstream[UPSTREAM] = ["read"];
		turns = [];
		party = false;
		readable = true;
		roles = ["chat:role:reader"];
		beforeGrant = undefined;
		beforeButtons = undefined;
		host = await testHost({
			discord: false,
			config: {
				dataDir,
				team: { id: crypto.randomUUID() },
				http: { publicUrl: origin, socketPath: join(dataDir, "app.sock") },
				access: {
					owners: [owner, second].map((name) => ({
						name,
						principal: name,
						identities: [`cards:${name}`],
					})),
					members: { identities: ["cards:member"] },
					provisioning: { chat: "admitted" },
				},
				agents: ["guide", "scout"].map((name) => ({
					name,
					displayName: name,
					prompt: "Help",
				})),
				coordinator: "guide",
			},
			runtime: {
				async runTurn(request) {
					turns.push(request);
					return { ok: true, text: "Received" };
				},
				stop: () => false,
				heldActions: async () => undefined,
				steer: async () => false,
				startFresh: async () => undefined,
				deleteConversation: async () => undefined,
				pendingConfirmation: () => undefined,
				recentTranscript: async () => [],
			},
			plugins: [
				mcpConnectors({
					contextForge: {
						url: forge.url,
						jwtSecret: "fixture",
						user: "admin@example.test",
					},
					resyncIntervalMs: 0,
				}),
				webConsole({
					origin,
					dataDir,
					assetDir,
					surface: "chat",
					mountPath: "/desk",
					routing: "path",
					admission: "access",
					panes: {
						owner: ["rooms", "connectors", "profile"],
						member: ["profile"],
					},
					appearance: { openCoordinator },
					verifier(request) {
						const name = request.headers.get("x-actor");
						return name
							? admitAs({ provider: "cards", subject: name, name, roles })
							: refuse("no actor");
					},
					features: ({ services }) => ({
						connectors: {
							manage: services.get(CONNECTORS),
							gateways: async () => [],
							servers: async () => [],
							usedBy: () => [],
						},
						party: {
							contains: (key) => party && key === room,
							list: async () => [],
						},
					}),
				}),
				definePlugin({
					name: "card-inbox",
					requires: [WEB_APP],
					setup: ({ services }) => {
						services.get(WEB_APP).registerRoomKind({
							kind: "inbox",
							label: UPSTREAM,
							list: async () => undefined,
							access: async (viewer, id) => {
								if (viewer.principalId !== owner) return;
								if (id === "shared-room")
									return { read: true, send: [], act: false };
								if (
									!readable ||
									!viewer.roles.includes("chat:role:reader") ||
									id !== "private-room"
								)
									return;
								await beforeGrant?.();
								return { read: true, send: ["turn"], act: true };
							},
							buttons: async () => {
								await beforeButtons?.();
								return ["open"];
							},
						});
						return {};
					},
				}),
			],
		});
		await until(
			() => !!host.context.services.get(AGENTS).directory.agent("scout"),
		);
	}

	const call = (path: string, who = owner, expected = who, body?: object) =>
		fetch(`http://localhost/desk/api/${path}`, {
			unix: join(dataDir, "app.sock"),
			headers: {
				origin,
				"x-actor": who,
				"x-task-principal": encodeURIComponent(expected),
				"content-type": "application/json",
			},
			...(body && { method: "POST", body: JSON.stringify(body) }),
		});

	async function watch() {
		const { app } = (await (await call("config")).json()) as ConfigView;
		const frames: string[] = [];
		socket = new WebSocket(
			`ws+unix://${join(dataDir, "app.sock")}:/desk/api/socket`,
			{
				protocols: [app?.protocol],
				headers: { origin, "x-actor": owner },
			} as never,
		);
		socket.onmessage = ({ data }) => {
			const frame = JSON.parse(String(data));
			frames.push(frame.connectorSources ? "sources" : frame.type);
		};
		await until(() => frames.includes("ready"));
		return async (frame = "changed") => {
			await until(() => frames.includes(frame));
			return frames.splice(0);
		};
	}

	const ask = async (channel: ChannelKey = room) => {
		const result = await host.runTool(
			"connector_add",
			{ name: "cardnotes", description: "Private purpose" },
			{
				channel,
				speaker: {
					id: `cards:${owner}`,
					principalId: owner,
					name: owner,
					tier: "owner",
				},
			},
		);
		expect(result).toContain(`${origin}/desk/connectors?add=`);
		return /add=([\w-]+)/.exec(result)?.[1] ?? "";
	};

	test("real connector_add, reload and form GET start no turn; a racing POST consumes once and replies only to the original room", async () => {
		await boot();
		const invalidated = await watch();
		const id = await ask();
		await invalidated();
		const path = `connectors/requests/${id}`;
		const response = await call(page);
		expect(response.status).toBe(200);
		const form = (await (await call(path)).json()) as { expiresAt: string };
		expect(form).toMatchObject({
			id,
			name: "cardnotes",
			description: "Private purpose",
		});
		const snapshot = {
			cards: [
				{ id, name: "cardnotes", source: "scout", expiresAt: form.expiresAt },
			],
		};
		expect(await response.json()).toEqual(snapshot);
		expect(await (await call(page)).json()).toEqual(snapshot);
		expect(turns).toHaveLength(0);
		expect(forge.gateways.size).toBe(0);
		const submit = () =>
			call(path, owner, owner, { url: UPSTREAM, token: "private-token" });
		const results = await Promise.all([submit(), submit()]);
		expect(results.map((res) => res.status).sort()).toEqual([201, 404]);
		expect(forge.gateways.size).toBe(1);
		await invalidated();
		expect(await (await call(page)).json()).toEqual({ cards: [] });
		expect((await call(path)).status).toBe(404);
		await until(() => turns.length > 0);
		expect(turns.map((turn) => turn.channel)).toEqual([room]);
		expect(turns[0]?.text).not.toContain("tok-5be1d0a7");
		expect(turns[0]?.text).not.toContain("private-token");
	});

	test("ready identity, current room and Party exclusions, expiry, and no free text on cards", async () => {
		await boot();
		const id = await ask();
		expect((await call(page, "member")).ok).toBe(false);
		expect((await call(`connectors/requests/${id}`, "member")).ok).toBe(false);
		expect((await call(page, second, owner)).ok).toBe(false);
		expect(await (await call(page, second)).json()).toEqual({ cards: [] });
		// An existing owner link still opens under the same form rules as before.
		expect((await call(`connectors/requests/${id}`, second)).status).toBe(200);
		party = true;
		expect(await (await call(page)).json()).toEqual({ cards: [] });
		party = false;
		const db = host.context.database();
		await db`UPDATE web_connector_add_requests SET expires_at=now() WHERE id=${id}`;
		expect(await (await call(page)).json()).toEqual({ cards: [] });
		await ask("chat:agent.absent");
		const requests = host.context.services.get(CONNECTOR_ADD_REQUESTS);
		await requests.create({
			requestedBy: owner,
			conversation: room,
			name: UPSTREAM,
			description: "private-token",
		});
		const snapshot = await (await call(page)).json();
		expect(snapshot).toEqual({
			cards: [
				{
					id: expect.any(String),
					source: "scout",
					expiresAt: expect.any(String),
				},
			],
		});
		expect(JSON.stringify(snapshot)).not.toContain("private-");
	});

	test("thread vs direct and host kind, without thread title, host id, kind label or unreadable sources", async () => {
		await boot();
		await host.context.database()`INSERT INTO web_threads (id, parent, title) VALUES (${thread}, ${room}, ${UPSTREAM})`;
		const direct = await ask();
		const child = await ask(`chat:${thread}`);
		const inbox = await ask("chat:inbox.private-room");
		await ask("chat:inbox.denied-room");
		const common = { name: "cardnotes", expiresAt: expect.any(String) };
		expect(await (await call(page)).json()).toEqual({
			cards: [
				{ ...common, id: direct, source: "scout" },
				{ ...common, id: child, source: "scout", thread: true },
				{ ...common, id: inbox, source: "inbox" },
			],
		});
		party = true;
		expect(await (await call(page)).json()).toEqual({
			cards: [{ ...common, id: inbox, source: "inbox" }],
		});
	});

	test("a direct primary socket with no host subscriptions hears a grant change and stale grants cannot revive a request", async () => {
		await boot();
		const invalidated = await watch();
		const id = await ask("chat:inbox.private-room");
		await invalidated();
		expect(await (await call(page)).json()).toMatchObject({ cards: [{ id }] });
		const web = host.context.services.get(WEB_APP);
		web.rooms.changed("chat:inbox.private-room");
		await invalidated("sources");
		expect(await (await call(page)).json()).toMatchObject({ cards: [{ id }] });
		readable = false;
		web.rooms.accessChanged(owner);
		await invalidated("sources");
		expect(await (await call(page)).json()).toEqual({ cards: [] });
		expect((await call(`connectors/requests/${id}`)).status).toBe(200);
		readable = true;
		web.rooms.accessChanged(owner);
		const held = Promise.withResolvers<void>();
		let started = false;
		beforeGrant = () => {
			started = true;
			return held.promise;
		};
		const pending = call(page);
		try {
			await until(() => started);
			readable = false;
			web.rooms.accessChanged(owner);
		} finally {
			held.resolve();
		}
		const stale = await pending;
		expect(stale.status).toBe(404);
		expect(await (await call(page)).json()).toEqual({ cards: [] });
	});

	test("unrelated access changes leave a pending grant intact", async () => {
		await boot();
		const id = await ask("chat:inbox.private-room");
		const { rooms } = host.context.services.get(WEB_APP);
		beforeGrant = async () => {
			rooms.accessChanged(second);
			rooms.changed("chat:inbox.shared-room");
		};
		expect(await (await call(page)).json()).toMatchObject({ cards: [{ id }] });
	});

	for (const change of ["replace", "mutate"]) {
		test(`the final verifier can ${change} the same owner's roles while a grant is pending`, async () => {
			await boot();
			const direct = await ask();
			const shared = await ask("chat:inbox.shared-room");
			const privateId = await ask("chat:inbox.private-room");
			const held = Promise.withResolvers<void>();
			const entered = Promise.withResolvers<void>();
			beforeGrant = () => {
				entered.resolve();
				return held.promise;
			};
			const pending = call(page);
			await entered.promise;
			if (change === "replace") roles = [];
			else roles.length = 0;
			held.resolve();
			const common = { name: "cardnotes", expiresAt: expect.any(String) };
			const allowed = {
				cards: [
					{ ...common, id: direct, source: "scout" },
					{ ...common, id: shared, source: "inbox" },
				],
			};
			expect(await (await pending).json()).toEqual(allowed);
			expect(await (await call(page)).json()).toEqual(allowed);
			expect((await call(`connectors/requests/${privateId}`)).status).toBe(200);
			expect(turns).toHaveLength(0);
		});
	}

	test("changed(room) fences a connector read before an older card finishes loading buttons", async () => {
		await boot();
		const received = await watch();
		const key = "chat:inbox.private-room";
		const id = await ask(key);
		await received();
		const web = host.context.services.get(WEB_APP);
		let following = false;
		beforeGrant = async () => {
			following = true;
		};
		socket?.send(JSON.stringify({ type: "subscribe", room: key }));
		await until(() => following);
		const buttons = Promise.withResolvers<void>();
		const blocked = Promise.withResolvers<void>();
		beforeButtons = () => {
			blocked.resolve();
			return buttons.promise;
		};
		const grant = Promise.withResolvers<void>();
		try {
			await web.rooms.card(key, {
				title: "Earlier card",
				body: "",
				buttons: [{ id: "open", label: "Open" }],
			});
			await blocked.promise;
			const entered = Promise.withResolvers<void>();
			beforeGrant = () => {
				entered.resolve();
				return grant.promise;
			};
			const pending = call(page);
			await entered.promise;
			readable = false;
			web.rooms.changed(key);
			grant.resolve();
			const response = await pending;
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain(id);
		} finally {
			grant.resolve();
			buttons.resolve();
		}
		expect(await received("room_changed")).not.toContain("host_card");
		expect(await (await call(page)).json()).toEqual({ cards: [] });
		expect((await call(`connectors/requests/${id}`)).status).toBe(200);
		expect(turns).toHaveLength(0);
	});

	test("without the coordinator opt-in the original link still works, but no projection is served", async () => {
		await boot(false);
		const id = await ask();
		expect((await call(page)).status).toBe(404);
		expect((await call(`connectors/requests/${id}`)).status).toBe(200);
	});
});
