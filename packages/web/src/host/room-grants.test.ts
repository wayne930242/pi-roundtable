import { afterEach, expect, test } from "bun:test";
import { SQL } from "bun";
import type { ChannelKey, RouteSocket } from "pi-roundtable";
import {
	describeDb,
	partial,
	silentLogger,
	testDatabaseUrl,
} from "pi-roundtable/testing";
import { APP_PROTOCOL, type ServerFrame } from "../api-types.ts";
import { HttpError } from "../app/api-http.ts";
import { OwnerDesk } from "../app/desk.ts";
import { SocketRoute, type SocketRouteOptions } from "../app/socket.ts";
import { type AppSocket, Sockets } from "../app/sockets.ts";
import {
	type Authenticator,
	createAuthenticator,
} from "../auth/authenticator.ts";
import { OidcLogin } from "../auth/oidc.ts";
import type { OidcLoginOptions } from "../auth/oidc-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { firstReaderCases } from "../testing/room-first-reader-cases.ts";
import { readerCases } from "../testing/room-reader-cases.ts";
import {
	type AccessIdentity,
	accessVisitors,
	type ConsoleIdentity,
	consoleVisitors,
	type Visitor,
} from "../visitors.ts";
import { type Viewer, viewerOf, WebAppRegistry } from "../web-app.ts";
import { HostApp, type HostAppOptions } from "./host-app.ts";

const origin = "https://app.example.test";
const mount = "/console";
const path = `${mount}/api/socket`;
const room: ChannelKey = "app:board.room1234";
const role = "app:role:reader";
const drain = () => new Promise<void>((done) => setImmediate(done));
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	await drain();
});

function pause() {
	const wait = Promise.withResolvers<void>();
	cleanup.push(wait.resolve);
	return wait;
}

async function oidc(member: boolean) {
	const sql = new SQL(testDatabaseUrl);
	cleanup.push(() => sql.close());
	await WebSessions.migration.up(sql);
	const sessions = new WebSessions(sql, { days: 1 });
	const logger = silentLogger();
	const directory = {
		principalOf: async (name: string) => name.split(":").at(-1),
		principal: async (id: string) => ({ id, displayName: id, disabled: false }),
		tierOf: async () => "owner" as const,
		peek: async ({ subject }: { subject: string }) => ({
			principalId: subject,
			id: subject,
			name: subject,
			tier: "member" as const,
		}),
	};
	const identify = member
		? accessVisitors(partial<AccessIdentity>(directory), {
				surface: "app",
				logger,
			})
		: consoleVisitors(partial<ConsoleIdentity>(directory), { logger });
	const settings = partial<OidcLoginOptions["settings"]>({
		mode: "oidc",
		reauthHours: undefined,
	});
	const options = { identify, origin, mount, title: "Test", logger };
	const login = new OidcLogin({
		...options,
		settings,
		metadata: partial<OidcLoginOptions["metadata"]>({
			jwksUri: "https://idp.example.test/keys",
		}),
		sessions,
		key: Buffer.alloc(32),
		surface: "app",
		routing: "hash",
		keys: async () => {
			throw new Error("unexpected key request");
		},
	});
	const auth = createAuthenticator({
		...options,
		auth: settings,
		oidc: { login, sessions },
		dataDir: ".",
		listener: { id: "test", address: undefined },
	});
	return {
		...fixture(auth),
		signIn: async (id: string, roles: string[]) => {
			const { token } = await sessions.create(
				{ provider: "idp", subject: id, name: id, roles },
				id,
			);
			return {
				cookie: `__Secure-rt_session=${token}`,
				end: () => sessions.end(token),
			};
		},
	};
}

// Unlike the built-in visitors, this one can report new facts on the same socket.
function dynamic() {
	const roles = [role];
	const visitor: Visitor = {
		principal: { id: "ada", displayName: "Ada", disabled: false },
		speakerId: "idp:ada",
		tier: "owner",
		roles,
	};
	const hooks = { identity: async () => {}, refused: false };
	const auth: Authenticator = {
		authenticate: async () => ({ visitor }),
		recheck: async () => {
			const seen = { ...visitor };
			await hooks.identity();
			if (hooks.refused) return { refusal: "forbidden", status: 403 };
			return { visitor: seen };
		},
	};
	return { ...fixture(auth), visitor, roles, hooks };
}

function fixture(authenticator: Authenticator) {
	const registry = new WebAppRegistry("app");
	const logger = silentLogger();
	const sockets = new Sockets(logger);
	const reads: Viewer[] = [];
	const keys: (string | symbol)[][] = [];
	cleanup.push(() => {
		for (const fields of keys)
			expect(fields).toEqual([
				"name",
				"principalId",
				"roles",
				"speakerId",
				"tier",
			]);
	});
	const state = {
		read: async (_viewer: Viewer): Promise<boolean> => true,
		buttons: async (_viewer: Viewer) => {},
		gate: async () => {},
		gated: false,
	};
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async (viewer) => {
			keys.push(Reflect.ownKeys(viewer).sort());
			reads.push(structuredClone(viewer));
			const allowed = viewer.roles.includes(role);
			if ((await state.read(viewer)) && allowed)
				return { read: true, act: true, send: [] };
		},
		buttons: async (viewer) => {
			const buttons = viewer.tier === "owner" ? ["yes"] : [];
			await state.buttons(viewer);
			return buttons;
		},
	});
	const desk = new OwnerDesk({
		broadcast: (frame, key) => sockets.deliver(frame, { room: key }),
		graceMs: 60_000,
		namesOf: async () => [],
		resume: () => {},
		logger,
	});
	let clock = 1;
	const host = new HostApp({
		surface: "app",
		registry,
		sockets,
		desk,
		logger,
		now: () => clock,
		app: partial<HostAppOptions["app"]>({
			activityOf: () => ({ typing: false, stoppable: false }),
		}),
		cards: partial<HostAppOptions["cards"]>({
			create: async (key, card) => ({
				...card,
				room: key as ChannelKey,
				id: "one",
				createdAt: new Date(1),
				updatedAt: new Date(1),
			}),
			list: async () => [],
		}),
		log: partial<HostAppOptions["log"]>({
			appendOnce: async ({ room, text, kind, author }) => ({
				created: true,
				message: {
					id: 1,
					room,
					text,
					kind,
					author,
					files: [],
					at: new Date(1).toISOString(),
				},
			}),
			page: async () => ({ messages: [], more: false }),
		}),
		reads: partial<HostAppOptions["reads"]>({
			cursorOf: async () => undefined,
			marks: async () => [],
		}),
		files: partial({}),
		uploads: partial({}),
		rooms: partial({}),
		conversations: partial({}),
		nameOf: async (id) => id,
		roomUrl: (key) => key,
		maxFileBytes: 1024,
	});
	host.install();
	sockets.setRoomReader((c, key) => host.access.readNow(c, key));
	const route = new SocketRoute({
		path,
		origin,
		authenticator,
		sockets,
		registry,
		desk,
		logger,
		gate: {
			required: async () => {
				await state.gate();
				return state.gated
					? [
							{
								id: "terms",
								label: "Terms",
								required: true,
								open: { page: "terms" },
							},
						]
					: [];
			},
			onChanged: () => () => {},
		},
		surface: partial({}),
		rooms: partial({}),
		blockAnswers: partial({}),
		conversations: partial({}),
		uploads: partial<SocketRouteOptions["uploads"]>({ maxBytes: 1 }),
		audienceOf: (key) => ({ room: key }),
	}).route();
	cleanup.push(() => {
		sockets.each(
			() => true,
			(c) => sockets.remove(c),
		);
		desk.stop();
		host.stop();
	});
	async function connect(cookie = "") {
		const accepted = await route.accept(
			new Request(origin + path, {
				headers: { cookie, origin, "sec-websocket-protocol": APP_PROTOCOL },
			}),
		);
		if (accepted instanceof Response)
			throw new Error(`upgrade: ${accepted.status}`);
		const { data } = accepted;
		const frames: string[] = [];
		const ready = Promise.withResolvers<void>();
		let closed = false;
		const socket: RouteSocket<AppSocket> = {
			data,
			send: (message) => {
				const frame: ServerFrame = JSON.parse(String(message));
				if (frame.type === "ready") ready.resolve();
				else if (frame.type === "host_message")
					frames.push(`post:${frame.message.text}`);
				else if (frame.type === "host_card")
					frames.push(`card:${frame.card.buttons?.length ?? 0}`);
				else if (frame.type === "refused") frames.push(`refused:${frame.code}`);
				else if (frame.type === "room_changed" && !data.subscriptions.has(room))
					frames.push("revoked");
				else frames.push(frame.type);
				return "sent";
			},
			close: (code) => {
				closed = true;
				route.close?.(socket, code ?? 1000, "");
			},
		};
		route.open?.(socket);
		await ready.promise;
		const send = (frame: object) =>
			route.message(socket, JSON.stringify(frame));
		return {
			frames,
			data,
			closed: () => closed,
			close: () => socket.close(1000, ""),
			join: (key = room) => send({ type: "subscribe", room: key }),
			leave: (key = room) => send({ type: "unsubscribe", room: key }),
			check: () => send({ type: "visibility", visible: true }),
			granted: () => host.access.readNow(data, room),
		};
	}
	return {
		state,
		reads,
		connect,
		host,
		registry,
		advance: (ms: number) => {
			clock += ms;
		},
		post: async (text: string, key = room) => {
			await registry.rooms.post(key, {
				author: { kind: "member", name: "Host" },
				text,
			});
			await drain();
		},
		card: async (key = room) => {
			await registry.rooms.card(key, {
				title: "Choose",
				body: "Test",
				buttons: [{ id: "yes", label: "Yes" }],
			});
			await drain();
		},
		rest: async (cookie = "") => {
			const request = new Request(`${origin}${mount}/api/host/board/room1234`, {
				headers: { cookie },
			});
			const admission = await authenticator.authenticate(request);
			if ("refusal" in admission) throw new Error(admission.refusal);
			const area = registry.areaFor("host");
			if (!area) throw new Error("missing host area");
			try {
				const { visitor } = admission;
				return (
					await area.handle(request, ["board", "room1234"], {
						visitor,
						viewer: viewerOf(visitor),
					})
				).status;
			} catch (error) {
				if (error instanceof HttpError) return error.status;
				throw error;
			}
		},
	};
}

describeDb("ordinary room reads on real OIDC sessions", () => {
	for (const member of [false, true]) {
		const tier = member ? "member" : "owner";
		test(`${tier}: a second login without the reader role cannot spend the previous login's grant`, async () => {
			const f = await oidc(member);
			const roles = [role];
			const first = await f.signIn("ada", roles);
			const old = await f.connect(first.cookie);
			const peer = await f.connect((await f.signIn("bea", [role])).cookie);
			await old.join();
			await peer.join();
			roles.length = 0;
			await old.check();
			expect(old.data.roles).toEqual([role]);
			expect(old.data.tier).toBe(tier);
			await f.post("first");
			expect(old.frames).toEqual(["post:first"]);
			expect(await first.end()).toBeDefined();
			await old.check();
			expect(old.closed()).toBe(true);
			const next = await f.connect((await f.signIn("ada", roles)).cookie);
			expect(next.data.roles).toEqual([]);
			await next.join();
			await f.post("second");
			expect(peer.frames).toEqual(["post:first", "post:second"]);
			expect(old.frames).toEqual(["post:first"]);
			expect([next.data.subscriptions.has(room), next.frames]).toEqual([
				false,
				["refused:unknown_room"],
			]);
			expect(f.reads.map((v) => v.roles)).toEqual([[role], [role], []]);
		});
		test(`${tier}: even equal sign-in facts do not pool REST or socket grants`, async () => {
			const f = await oidc(member);
			const first = await f.signIn("ada", [role]);
			const next = await f.signIn("ada", [role]);
			const a = await f.connect(first.cookie);
			const b = await f.connect(next.cookie);
			await a.join();
			f.state.read = async () => false;
			await b.join();
			await f.post("only first");
			expect(a.frames).toEqual(["post:only first"]);
			expect([b.frames, await f.rest(next.cookie)]).toEqual([
				["refused:unknown_room"],
				404,
			]);
			expect(f.reads).toHaveLength(3);
		});
	}
});

for (const source of ["socket", "rest"]) {
	test(`a pending ${source} read cannot admit or delay a different login or REST request`, async () => {
		const f = dynamic();
		const a = await f.connect();
		const b = await f.connect();
		const first = pause();
		f.state.read = async () => {
			f.state.read = async () => false;
			await first.promise;
			return true;
		};
		const pending = source === "socket" ? a.join() : f.rest();
		await drain();
		expect(f.reads).toHaveLength(1);
		const join = b.join();
		const denied = f.rest();
		await drain();
		const early = [...b.frames];
		first.resolve();
		await join;
		expect(await pending).toBe(source === "socket" ? undefined : 200);
		await f.post("after");
		expect([early, b.frames, await denied]).toEqual([
			["refused:unknown_room"],
			["refused:unknown_room"],
			404,
		]);
		expect(a.frames).toEqual(source === "socket" ? ["post:after"] : []);
	});
}

for (const fact of ["roles", "in-place", "tier", "speaker", "name"]) {
	test(`viewer change (${fact}) holds the room before the gate returns; only that socket loses access`, async () => {
		const f = dynamic();
		const a = await f.connect();
		const b = await f.connect();
		await a.join();
		await b.join();
		const gate = pause();
		const read = pause();
		f.state.gate = () => gate.promise;
		f.state.read = async () => {
			await read.promise;
			return false;
		};
		if (fact === "roles") f.visitor.roles = [];
		if (fact === "in-place") {
			// A different sign-in keeps its original array.
			b.data.roles = [...b.data.roles];
			f.roles.length = 0;
		}
		if (fact === "tier") f.visitor.tier = "member";
		if (fact === "speaker") f.visitor.speakerId = "idp:else";
		if (fact === "name") f.visitor.principal.displayName = "Updated";
		const updating = a.check();
		await f.post("gate");
		const held = a.granted();
		gate.resolve();
		await updating;
		await f.post("read");
		read.resolve();
		await drain();
		await f.post("after");
		expect(b.frames).toEqual(["post:gate", "post:read", "post:after"]);
		expect([held, a.frames, a.data.subscriptions.has(room)]).toEqual([
			false,
			["revoked"],
			false,
		]);
		expect(f.reads.at(-1)).toEqual(viewerOf(f.visitor));
	});
}

for (const latest of [false, true]) {
	for (const first of ["new", "old"]) {
		test(`a replacement reader check wins across an async card: ${first} first, latest grant ${latest}`, async () => {
			const f = dynamic();
			const a = await f.connect();
			await a.join();
			const buttons = pause();
			const old = pause();
			const next = pause();
			f.state.buttons = () => buttons.promise;
			await f.card();
			f.state.read = async () => {
				f.state.read = async () => {
					await next.promise;
					return latest;
				};
				await old.promise;
				return !latest;
			};
			f.registry.rooms.accessChanged("ada");
			await drain();
			f.visitor.tier = "member";
			await a.check();
			buttons.resolve();
			await f.post("next");
			expect(a.frames).toEqual([]);
			if (first === "old") {
				old.resolve();
				await drain();
				expect(a.frames).toEqual([]);
			}
			next.resolve();
			await drain();
			const expected = latest ? ["card:0", "post:next"] : ["revoked"];
			expect(a.frames).toEqual(expected);
			old.resolve();
			await f.post("last");
			expect(a.granted()).toBe(latest);
			expect(a.frames).toEqual(latest ? [...expected, "post:last"] : expected);
		});
	}
}

export type ReaderFixture = ReturnType<typeof dynamic>;
firstReaderCases(dynamic, pause, drain, role);
readerCases(dynamic, pause, drain, role);

test("a late identity response cannot restore the previous reader facts", async () => {
	const f = dynamic();
	const a = await f.connect();
	await a.join();
	const old = pause();
	f.hooks.identity = () => old.promise;
	const checking = a.check();
	await drain();
	f.hooks.identity = async () => {};
	const pending = pause();
	f.state.read = async () => {
		await pending.promise;
		return true;
	};
	f.visitor.roles = [];
	await a.check();
	await drain();
	old.resolve();
	await checking;
	await f.post("between");
	pending.resolve();
	await drain();
	await f.post("after");
	expect([a.frames, a.granted()]).toEqual([["revoked"], false]);
});

for (const cancel of ["leave", "close", "stop"]) {
	test(`${cancel} retires a pending denial without a direct notice`, async () => {
		const f = dynamic();
		const a = await f.connect();
		await a.join();
		const read = pause();
		f.state.read = async () => {
			await read.promise;
			return false;
		};
		f.registry.rooms.accessChanged("ada");
		await f.post("held");
		if (cancel === "leave") await a.leave();
		if (cancel === "close") a.close();
		if (cancel === "stop") f.host.stop();
		read.resolve();
		await drain();
		expect(a.frames).toEqual([]);
		expect(a.granted()).toBe(false);
	});
}

test("a different principal cannot inherit the subscription or queue work for the original login", async () => {
	const f = dynamic();
	const a = await f.connect();
	await a.join();
	f.visitor.principal.id = "other";
	await a.check();
	await f.post("other");
	expect(a.frames).toEqual([]);
	expect(a.granted()).toBe(false);
	expect(a.closed()).toBe(true);
	f.visitor.principal.id = "ada";
	await a.check();
	await a.join();
	const fresh = await f.connect();
	await fresh.join();
	await f.post("fresh");
	expect(a.frames).toEqual([]);
	expect(a.granted()).toBe(false);
	expect(fresh.frames).toEqual(["post:fresh"]);
	expect(f.reads.map((v) => v.principalId)).toEqual(["ada", "ada"]);
});

test("a denial from a previous role array cannot evict a reader after the array changes in place", async () => {
	const f = dynamic();
	const a = await f.connect();
	await a.join();
	const old = pause();
	f.state.read = async () => {
		f.state.read = async () => true;
		await old.promise;
		return false;
	};
	f.registry.rooms.accessChanged("ada");
	await drain();
	f.roles.push("app:role:editor");
	old.resolve();
	await drain();
	await a.check();
	await f.post("current");
	expect(a.frames).toEqual(["post:current"]);
	expect(f.reads.at(-1)?.roles).toEqual(f.roles);
});

test("a refused leave retains the new identity check but not the previous stream", async () => {
	const f = dynamic();
	const a = await f.connect();
	await a.join();
	const read = pause();
	f.state.read = async () => {
		await read.promise;
		return true;
	};
	f.visitor.speakerId = "idp:new";
	await a.check();
	await f.post("before leave");
	f.state.gated = true;
	await a.leave();
	await f.post("during gate");
	f.state.gated = false;
	await a.check();
	await f.post("after gate");
	expect(a.frames).toEqual(["gate", "refused:gated", "gate"]);
	read.resolve();
	await drain();
	expect(a.frames).toEqual([
		"gate",
		"refused:gated",
		"gate",
		"post:after gate",
	]);
});

test("unchanged viewer facts retain the original ten-second grant", async () => {
	const f = dynamic();
	const a = await f.connect();
	await a.join();
	f.visitor.roles = [role];
	await a.check();
	f.advance(10_000);
	expect(a.granted()).toBe(true);
	expect(f.reads).toHaveLength(1);
	f.advance(1);
	expect(a.granted()).toBe(false);
});

test("a pending subscription cannot spend a former viewer's answer after the facts change back", async () => {
	const f = dynamic();
	const a = await f.connect();
	const read = pause();
	f.state.read = async () => {
		await read.promise;
		return true;
	};
	const pending = a.join();
	await drain();
	f.visitor.roles = [];
	await a.check();
	f.visitor.roles = [role];
	await a.check();
	read.resolve();
	await pending;
	await f.post("after");
	expect(a.data.subscriptions.has(room)).toBe(false);
	expect(a.granted()).toBe(false);
	expect(a.frames).not.toContain("post:after");
});
